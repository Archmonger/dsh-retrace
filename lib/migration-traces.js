/**
 * dsh-simple-chat-edit — lib/migration-traces.js
 *
 * **Pre-migration translation**: converts legacy **illegal event types** into **trace** forms that are officially legal and recognized by the reader side.
 *
 * Background:
 *  - Early versions left two self-invented types that are not on the official v0 frozen list:
 *      `retrace/goal-marker` (semantics = trace that "the goal was once cleared"; `data` = `{originalOperation}`)
 *      `retrace/marker` (**product of `dsh-log-contract --neutralize`**, based on
 *        `dsh-log-contract/lib/repair.js`: `delete v.surfaceOp;
 *        delete v.sourceEventSeqs; v.type='retrace/marker'; v.ignorable=true`
 *        — i.e., **the shadow semantics were already removed at neutralization time**, only remains like `editor{targetSeq,text}` are left)
 *  - ⇒ **Both kinds** are "traces/remains", **neither carries shadow semantics** ⇒ **translate by the same method** (no verification of targetShadowed,
 *    no risk of "functional regression"; see the dev log for engineering rule revisions).
 *  - The official v0→v1 edge **rejects all unknown historical types** (even `ignorable: true`)
 *    (`@deepseek-ai/dsh-session-format-v0-to-v1/lib/index.js` —
 *     `format v0 contains unknown historical event type … even when ignorable`)
 *    ⇒ sessions containing these types are **permanently un-migratable**.
 *  - Handling policy: **do not delete** (preserve functional traces) ⇒ can only **translate**, cannot discard.
 *
 * This module does three things (all **in-place**, re-runnable):
 *  ① **Preserve traces**: original type / original seq / original time / original `data` (member by member; **null values** like `turn:null`/`step:null`
 *     are explicitly cleaned and recorded in `droppedNullKeys`) — **not one lost**;
 *  ② **Legal**: rewrite into `feedback/record` + `data.text` (see the rationale for the choice
 *     in the TRACE block of `lib/marker-carrier.js` — the official vocabulary has exactly one free-text member,
 *     not surface-eligible ⇒ not projected, not consumed by token-meter, does not fabricate any id/coordinates);
 *  ③ **Idempotent**: seq / time / **line count are all untouched** (only `type` and `data` are changed); a re-run that finds no
 *     illegal types makes zero changes (and already-translated traces are recognized by `isTraceEvent`, not double-wrapped).
 *
 * ⚠️ This module **only does text-level in-place rewriting**, no compression/persistence policy: the caller (CLI / external caller) is responsible
 *    for copies, sha256, backups. Production files are always read-only.
 */
import {
  LEGACY_TRACE_TYPES,
  TRACE_EVENT_TYPE,
  encodeTraceText,
  isTraceEvent,
} from './marker-carrier.js'

/** Legacy illegal type → trace kind. */
const KIND_OF_LEGACY = Object.freeze({
  'retrace/goal-marker': 'goal-marker',
  'retrace/marker': 'marker',
})

/**
 * Old payload keys regarded as **null values** that must be cleaned (`null` = there was simply no step context at the time,
 * synonymous with "key missing"; writing them into the new form would only mislead the reader into thinking there is turn/step semantics).
 */
const NULL_MEANINGLESS_KEYS = Object.freeze(['turn', 'step'])

/** Whether this type is a legacy illegal type this module is responsible for translating. */
export function isLegacyTraceType(type) {
  return LEGACY_TRACE_TYPES.includes(type)
}

/**
 * Single legacy event → trace event (**pure function**; non-target types return null).
 *
 * Shape: the envelope keeps only `type`/`seq`/`time`, `data` has exactly one `text` member — the official
 * `feedback/record` frozen vocabulary is exactly this one entry (`disposition(["text"])`, no optional/opaque);
 * one extra member and the official payload validator rejects it. The original `ignorable` is **removed as well**: the carrier type
 * is already an officially known type, and the premise "only unknown types need ignorable" disappears (keeping or removing it
 * does not affect legality; removing it reduces semantic noise).
 *
 * @param {object} event - the original legacy event
 * @returns {{event:object, kind:string, droppedNullKeys:string[]}|null}
 */
export function traceEventFor(event) {
  const kind = KIND_OF_LEGACY[event?.type]
  if (kind === undefined) return null
  const seq = Number.isSafeInteger(event.seq) ? event.seq : null
  const time = Number.isSafeInteger(event.time) ? event.time : 0
  const originalData = (event.data && typeof event.data === 'object' && !Array.isArray(event.data))
    ? { ...event.data }
    : {}
  const droppedNullKeys = []
  for (const key of NULL_MEANINGLESS_KEYS) {
    if (Object.hasOwn(originalData, key) && originalData[key] === null) {
      delete originalData[key]
      droppedNullKeys.push(key)
    }
  }
  const text = encodeTraceText({
    v: 1,
    kind,
    originalType: event.type,
    originalSeq: seq,
    originalTime: time,
    originalOperation: originalData.originalOperation,
    targetSeq: originalData.editor?.targetSeq,
    messageId: originalData.message?.id,
    text: originalData.editor?.text,
    // Member-by-member trace: the cleaned original data is kept whole (unknown members are not dropped either).
    originalData,
    droppedNullKeys: droppedNullKeys.length > 0 ? droppedNullKeys : undefined,
  })
  return {
    kind,
    droppedNullKeys,
    event: { type: TRACE_EVENT_TYPE, seq, time, data: { text } },
  }
}

/**
 * Pre-migration translation of a whole JSONL text (**pure function**, line count unchanged).
 *
 * Line by line: parsable and `type` is a legacy illegal type → rewrite in place into a trace event; other lines are **kept as-is**
 * (including lines that cannot be parsed — no byte is silently dropped). Already-translated trace lines are recognized and counted
 * in `alreadyTranslated`, so repeated runs are idempotent.
 *
 * @param {string} text - the complete JSONL text including the header line
 * @returns {{text:string, changed:number, events:object[], alreadyTranslated:number, unparsable:number}}
 */
export function translateLegacyTraces(text) {
  const lines = String(text).split('\n')
  const events = []
  let changed = 0
  let alreadyTranslated = 0
  let unparsable = 0
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    if (raw.trim() === '') continue
    let parsed
    try { parsed = JSON.parse(raw) } catch { unparsable++; continue }
    if (isTraceEvent(parsed)) { alreadyTranslated++; continue }
    const traced = traceEventFor(parsed)
    if (traced === null) continue
    lines[i] = JSON.stringify(traced.event)
    changed++
    events.push({
      line: i,
      seq: parsed.seq,
      time: parsed.time,
      from: parsed.type,
      to: traced.event.type,
      kind: traced.kind,
      droppedNullKeys: traced.droppedNullKeys,
    })
  }
  return { text: lines.join('\n'), changed, events, alreadyTranslated, unparsable }
}
