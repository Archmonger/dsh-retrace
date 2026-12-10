/**
 * dsh-simple-chat-edit — lib/recall-index.js
 *
 * **Read-only index** of "delete/replace intervals" (pure functions, zero platform dependencies) — parses a full set of session events
 * into a list of "which delete/replace shadowed which original seq", and answers two queries:
 *   · Which delete shadowed this message (seq) — `recallOf(index, seq)`;
 *   · Which original seqs were shadowed, and where the originals are — `interval.targetSeqs` + the originals are still on the log
 *     at the same batch of seqs (append-only log: shadowing only affects the projection surface; not one byte of the original moves).
 *
 * Read = zero writes: this module only does in-memory parsing; no fs/network/session-write surface; assembled by host-core's
 * `recallIndex` op (read events come from the injected read-file chain, see readEvents in lib/adapter/dsh.js),
 * the read path writes nothing end-to-end.
 *
 * Interval entry shape (one entry = one replace shadow):
 *   {
 *     recallSeq,        // seq of the shadow carrier event
 *     markerId,         // carrier data.id (external replace events may be '')
 *     op,               // op segment ('recall'/'edit'/'regenerate'/'fold'…; external sources '')
 *     kind,             // 'marker' this plugin's two-segment carrier | 'legacy' old shape | 'external' replace written by others
 *     at,               // event timestamp (event.time; null when unavailable)
 *     shadowedRange,    // {start,end} carrier surfaceOp range
 *     targetSeqs,       // shadowed original seqs (same value convention as marker-carrier)
 *     targetSeqsKnown,  // whether targetSeqs got the complete list (false when the top-level array was stripped)
 *     sourceEventSeqs,  // carrier top-level provenance as-is ([] when absent)
 *     auditSeq,         // paired audit segment seq (null when absent)
 *   }
 *
 * Single-source-of-truth discipline: value extraction of the shadowed set (`carrierShadowedSeqs`), interval endpoints (`spanRangeOf`),
 * carrier identification (`isCarrierMarkerEvent`) all reuse lib/marker-carrier.js; this module does not write its own copy.
 */
import { MARKER_ID_PREFIXES, carrierShadowedSeqs, isCarrierMarkerEvent, isLegacyMarkerEvent, pairedAuditOf, spanRangeOf } from './marker-carrier.js'

/**
 * op segment of a marker id (raw value; unrecognized segments returned as-is).
 *
 * Deliberately different from `markerOpOfMarkerId` in lib/host-core.js: there it is **vocabulary validation** (unknown
 * op segments return '' so they can be rejected), here it is **fact reading** (markers with newly added op segments in the future
 * must also be listable as-is; the read side is permissive). id shape = `<prefix>-<op segment>-<time36>-<rand>`; the prefix is taken
 * from the same prefix table as marker-carrier.
 * @returns {string} '' = not this plugin's marker id
 */
export function markerIdOpSegment(id) {
  if (typeof id !== 'string' || id.length === 0) return ''
  for (const prefix of MARKER_ID_PREFIXES) {
    if (!id.startsWith(`${prefix}-`)) continue
    const rest = id.slice(prefix.length + 1)
    const cut = rest.indexOf('-')
    return cut === -1 ? rest : rest.slice(0, cut)
  }
  return ''
}

/** Text readable from the event (the text location of user/assistant/tool/command respectively; '' otherwise). */
export function eventReadableText(event) {
  const data = event?.data
  if (!data || typeof data !== 'object') return ''
  const collect = (content) => {
    if (!Array.isArray(content)) return []
    const out = []
    for (const block of content) {
      if (!block || typeof block !== 'object') continue
      if (block.type === 'text' && typeof block.text === 'string' && block.text.length > 0) out.push(block.text)
      if (Array.isArray(block.content)) out.push(...collect(block.content))
    }
    return out
  }
  if (event.type === 'user/message') return collect(data.content).join('\n')
  if (event.type === 'assistant/message') return collect(data.message?.content).join('\n')
  if (event.type === 'tool/result') return collect(data.message?.content).join('\n')
  if (event.type === 'command/run') {
    const args = typeof data.args === 'string' ? data.args.trim() : ''
    if (args !== '') return args
    return typeof data.name === 'string' && data.name !== '' ? `/${data.name}` : ''
  }
  return ''
}

/** Event role label (human-readable prefix of the reclaim copy). */
function eventRoleLabel(event) {
  if (event?.type === 'user/message') return 'user'
  if (event?.type === 'assistant/message') return 'assistant'
  if (event?.type === 'tool/result') return 'tool'
  if (event?.type === 'command/run') return 'command'
  return String(event?.type ?? 'unknown')
}

/**
 * One replace interval entry (shape see file header); non-replace events return null.
 * @param {object} event
 * @param {(seq:number)=>object|undefined} [eventAt] - audit pairing reader when the top-level array was stripped
 */
export function recallIntervalOf(event, eventAt) {
  const legacy = isLegacyMarkerEvent(event)
  const range = spanRangeOf(event?.surfaceOp)
  if (!range && !legacy) return null
  const markerId = String(event?.data?.id ?? event?.data?.message?.id ?? '')
  const opFromData = typeof event?.data?.op === 'string' ? event.data.op : ''
  const seqs = carrierShadowedSeqs(event, eventAt)
  let targetSeqs = seqs
  let known = seqs.length > 0
  if (!known && legacy) {
    const legacyTarget = event?.data?.editor?.targetSeq
    if (Number.isSafeInteger(legacyTarget)) {
      targetSeqs = [legacyTarget]
      known = true
    }
  }
  const paired = typeof eventAt === 'function' ? pairedAuditOf(event, eventAt) : null
  return {
    recallSeq: Number.isSafeInteger(event?.seq) ? event.seq : -1,
    markerId,
    op: opFromData !== '' ? opFromData : markerIdOpSegment(markerId),
    kind: isCarrierMarkerEvent(event) ? 'marker' : (legacy ? 'legacy' : 'external'),
    at: Number.isSafeInteger(event?.time) ? event.time : null,
    shadowedRange: range,
    targetSeqs: targetSeqs.slice(),
    targetSeqsKnown: known,
    sourceEventSeqs: Array.isArray(event?.sourceEventSeqs)
      ? event.sourceEventSeqs.filter((s) => Number.isSafeInteger(s))
      : [],
    auditSeq: Number.isSafeInteger(paired?.seq) ? paired.seq : null,
  }
}

/**
 * Full events → interval list (ascending by recallSeq).
 * @param {Array<object>} events
 * @param {{ops?: string[]}} [opts] - filter by op segment (e.g. ['recall'])
 */
export function recallIntervalsFromEvents(events, opts = {}) {
  const out = []
  if (!Array.isArray(events)) return out
  const bySeq = new Map()
  for (const event of events) {
    if (event && Number.isSafeInteger(event.seq)) bySeq.set(event.seq, event)
  }
  const eventAt = (seq) => bySeq.get(seq)
  const filter = Array.isArray(opts?.ops) && opts.ops.length > 0 ? new Set(opts.ops) : null
  for (const event of events) {
    const entry = recallIntervalOf(event, eventAt)
    if (!entry) continue
    if (filter && !filter.has(entry.op)) continue
    out.push(entry)
  }
  out.sort((a, b) => a.recallSeq - b.recallSeq)
  return out
}

/**
 * Build the index (optional sessionId carried with the index, for per-session archiving/querying).
 * @param {Array<object>} events - full events (the event table given by the read-file chain)
 * @param {{sessionId?: string}} [opts]
 * @returns {{sessionId:string, intervals:Array, shadowedSeqs:number[], bySeq:Map<number, Array>}}
 */
export function buildRecallIndex(events, opts = {}) {
  const intervals = recallIntervalsFromEvents(events, opts)
  const bySeq = new Map()
  const union = new Set()
  for (const entry of intervals) {
    for (const seq of entry.targetSeqs) {
      union.add(seq)
      const list = bySeq.get(seq) ?? []
      list.push(entry)
      bySeq.set(seq, list)
    }
  }
  return {
    sessionId: typeof opts?.sessionId === 'string' ? opts.sessionId : '',
    intervals,
    shadowedSeqs: [...union].sort((a, b) => a - b),
    bySeq,
  }
}

/** Whether the interval shadows this seq (list hit, or fallback within the interval range). */
export function intervalCoversSeq(entry, seq) {
  if (!entry || !Number.isSafeInteger(seq)) return false
  if (entry.targetSeqs.includes(seq)) return true
  const range = entry.shadowedRange
  return Boolean(range) && seq >= range.start && seq <= range.end
}

/** All intervals shadowing this seq (new → old; not shadowed ⇒ []). */
export function recallsOf(index, seq) {
  const out = []
  if (!index || !Number.isSafeInteger(seq)) return out
  for (const entry of index.intervals) {
    if (intervalCoversSeq(entry, seq)) out.push(entry)
  }
  out.reverse()
  return out
}

/** The **most recent** interval shadowing this seq (not shadowed ⇒ null). */
export function recallOf(index, seq) {
  return recallsOf(index, seq)[0] ?? null
}

/** Whether this seq is shadowed by a delete/replace. */
export function isRecalled(index, seq) {
  return recallOf(index, seq) !== null
}

/**
 * Locate an interval by marker: markerSeq (carrier seq) first, otherwise markerId (carrier data.id).
 * @returns {object|null}
 */
export function intervalForMarker(index, { markerSeq, markerId } = {}) {
  if (!index) return null
  const wantSeq = Number(markerSeq)
  const wantId = typeof markerId === 'string' ? markerId : ''
  for (const entry of index.intervals) {
    if (Number.isSafeInteger(wantSeq) && wantSeq >= 0 && entry.recallSeq === wantSeq) return entry
    if (wantId !== '' && entry.markerId === wantId) return entry
  }
  return null
}

/** Human-readable opening of the reclaim copy (one line: this is an added copy; the original is untouched). */
export function reclaimCopyHeader(entry) {
  const seqs = entry.targetSeqs.length > 0 ? entry.targetSeqs.join(',') : `区间 ${entry.shadowedRange?.start}..${entry.shadowedRange?.end}`
  return `（原文回收副本 · 仅追加,不改动日志既有行）删除/替换标记 seq=${entry.recallSeq}${entry.markerId !== '' ? ` id=${entry.markerId}` : ''} 遮蔽的原文 seq=${seqs};原文仍在日志同一批 seq 上,以下为逐条可读副本:`
}

/**
 * Readable copy text of the interval's shadowed originals (one line each: ` [seq=N · role] text`).
 * Events whose text can't be read get a placeholder line (no silent drop: the value of reclaim is saying clearly
 * "where the original is").
 * @param {Array<object>} events - full events
 * @param {object} entry - interval entry from `recallIntervalOf`
 */
export function reclaimCopyText(events, entry) {
  if (!entry) return ''
  const bySeq = new Map()
  for (const event of events ?? []) {
    if (event && Number.isSafeInteger(event.seq)) bySeq.set(event.seq, event)
  }
  const seqs = entry.targetSeqs.length > 0 ? entry.targetSeqs : []
  const lines = [reclaimCopyHeader(entry)]
  for (const seq of seqs) {
    const event = bySeq.get(seq)
    const text = event ? eventReadableText(event) : ''
    lines.push(text !== ''
      ? ` [seq=${seq} · ${eventRoleLabel(event)}] ${text}`
      : ` [seq=${seq} · ${event ? eventRoleLabel(event) : 'missing'}] (无可读文本)`)
  }
  return lines.join('\n')
}
