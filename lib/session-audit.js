/**
 * dsh-simple-chat-edit — lib/session-audit.js
 *
 * Read-only session audit for the Manage Edits tab (replaces the deleted
 * `retrace` archaeology CLI):
 *
 *   · auditStats(events)        — calls/results, orphans, pairing rate,
 *                                 output bytes, top commands (CLI `index`).
 *   · searchToolCalls(events)   — command-regex search (CLI `query --cmd`).
 *   · exportToolOutputs(events) — matched raw tool outputs (CLI `extract`).
 *   · fileHistory(events)       — per-file write/edit version timeline
 *                                 (CLI `file-history`).
 *   · diffFileVersions(events)  — unified line diff between two versions
 *                                 (CLI `file-diff`).
 *
 * Pure and read-only: every function takes the session event array and returns
 * plain data; nothing touches the log. The host ops in lib/index.js feed them
 * `sessionEvents(session)`.
 */
import { auditToolCalls, indexToolCalls, extractToolOutputs, extractText, toolCommandOf } from 'dsh-log-contract'

/** File-writing tool names (same family as host-core WRITE_TOOLS). */
const WRITE_NAMES = /^(?:fs\.)?(?:write|edit|create|append|patch|apply-patch)$/i

/** Cap on the output preview returned by search (the export keeps more). */
export const SEARCH_PREVIEW_CHARS = 400
/** Cap on the expanded output returned by search (one row at a time). */
export const SEARCH_EXPANDED_CHARS = 8_000
/** Cap on ONE exported tool output; larger outputs are truncated with a marker. */
export const EXPORT_MAX_OUTPUT_CHARS = 200_000
/** Cap on the total exported payload so one session cannot blow up the wire. */
export const EXPORT_MAX_TOTAL_CHARS = 8_000_000

/**
 * Extract one file write/edit op from a `tool/call` event.
 *
 * @returns {null | { path, kind: 'write'|'edit', content?, oldString?, newString?, seq, time, name }}
 */
export function fileOpFromCall(event) {
  if (event?.type !== 'tool/call') return null
  const name = typeof event.data?.name === 'string' ? event.data.name : ''
  if (!WRITE_NAMES.test(name)) return null
  let args = {}
  try {
    args = typeof event.data?.arguments === 'string' ? JSON.parse(event.data.arguments) : event.data?.arguments ?? {}
  } catch {
    return null
  }
  const path = args.file_path ?? args.path ?? args.filePath ?? args.file ?? args.target
  if (typeof path !== 'string' || path === '') return null
  const isEdit = /edit|patch/i.test(name)
  if (isEdit) {
    if (typeof args.old_string !== 'string' || typeof args.new_string !== 'string') return null
    return { path, kind: 'edit', oldString: args.old_string, newString: args.new_string, seq: event.seq, time: event.time, name }
  }
  if (typeof args.content !== 'string') return null
  return { path, kind: 'write', content: args.content, seq: event.seq, time: event.time, name }
}

/** Lightweight content hash (version identity only; not cryptographic). */
export function simpleHash(text) {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

/**
 * Replay every write/edit in the session → full content per version.
 *
 * @returns {{ files: Map<string, Array<{ seq, time, kind, tool, hash, size, content }>> }}
 */
export function replayFileHistory(events) {
  const files = new Map()
  for (const event of events) {
    const op = fileOpFromCall(event)
    if (!op) continue
    const history = files.get(op.path) ?? []
    let content
    if (op.kind === 'write') {
      content = op.content
    } else {
      const prev = history[history.length - 1]?.content ?? ''
      content = prev.includes(op.oldString) ? prev.replace(op.oldString, op.newString) : prev
    }
    history.push({
      seq: op.seq,
      time: op.time,
      kind: op.kind,
      tool: op.name,
      hash: simpleHash(content),
      size: content.length,
      content,
    })
    files.set(op.path, history)
  }
  return { files }
}

/**
 * Unified line diff. Uses a capped LCS for a readable middle, falling back to
 * prefix/suffix alignment when either side is very large.
 *
 * @returns {{ added: number, removed: number, lines: Array<{ op: 'same'|'add'|'del', text: string }> }}
 */
export function diffLines(a, b) {
  const al = String(a ?? '').split('\n')
  const bl = String(b ?? '').split('\n')
  const lines = []
  let added = 0
  let removed = 0
  let i = 0
  let j = 0
  while (i < al.length && j < bl.length && al[i] === bl[j]) {
    lines.push({ op: 'same', text: al[i] })
    i++
    j++
  }
  // Trim the common suffix, then diff the middle.
  let ae = al.length
  let be = bl.length
  while (ae > i && be > j && al[ae - 1] === bl[be - 1]) {
    ae--
    be--
  }
  const midA = al.slice(i, ae)
  const midB = bl.slice(j, be)
  if (midA.length > 0 && midB.length > 0 && midA.length <= 2000 && midB.length <= 2000) {
    for (const line of lcsDiff(midA, midB)) {
      lines.push(line)
      if (line.op === 'add') added++
      else if (line.op === 'del') removed++
    }
  } else {
    for (const text of midA) { lines.push({ op: 'del', text }); removed++ }
    for (const text of midB) { lines.push({ op: 'add', text }); added++ }
  }
  for (let k = ae; k < al.length; k++) lines.push({ op: 'same', text: al[k] })
  return { added, removed, lines }
}

/** Classic LCS table → add/del/same lines (small inputs only). */
function lcsDiff(a, b) {
  const n = a.length
  const m = b.length
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let x = n - 1; x >= 0; x--) {
    for (let y = m - 1; y >= 0; y--) {
      dp[x][y] = a[x] === b[y] ? dp[x + 1][y + 1] + 1 : Math.max(dp[x + 1][y], dp[x][y + 1])
    }
  }
  const out = []
  let x = 0
  let y = 0
  while (x < n && y < m) {
    if (a[x] === b[y]) {
      out.push({ op: 'same', text: a[x] })
      x++
      y++
    } else if (dp[x + 1][y] >= dp[x][y + 1]) {
      out.push({ op: 'del', text: a[x] })
      x++
    } else {
      out.push({ op: 'add', text: b[y] })
      y++
    }
  }
  while (x < n) out.push({ op: 'del', text: a[x++] })
  while (y < m) out.push({ op: 'add', text: b[y++] })
  return out
}

/** CLI `index` equivalent: aggregate audit stats. */
export function auditStats(events) {
  const report = auditToolCalls(events)
  return {
    calls: report.calls,
    results: report.results,
    paired: report.paired,
    orphans: report.orphans,
    pairingRate: report.pairingRate,
    outputBytes: report.outputBytes,
    commands: report.commands,
    largest: report.largest,
  }
}

/** Tool name per callId (indexToolCalls only keeps the command). */
function toolNamesOf(events) {
  const names = new Map()
  for (const event of events) {
    if (event?.type !== 'tool/call') continue
    const callId = event.data?.callId
    if (typeof callId === 'string' && callId !== '') {
      names.set(callId, typeof event.data?.name === 'string' ? event.data.name : '')
    }
  }
  return names
}

function argsPreviewOf(event) {
  try {
    const args = typeof event.data?.arguments === 'string' ? JSON.parse(event.data.arguments) : event.data?.arguments
    if (!args || typeof args !== 'object') return ''
    const preview = args.command ?? args.file_path ?? args.path ?? args.query ?? ''
    return typeof preview === 'string' ? preview.slice(0, 160) : ''
  } catch {
    return ''
  }
}

/**
 * CLI `query --cmd` equivalent: list tool calls whose command matches `pattern`
 * (empty pattern = every call). Includes the paired output size + a preview.
 *
 * @param {object[]} events
 * @param {{ pattern?: string, limit?: number }} [options]
 */
export function searchToolCalls(events, { pattern = '', limit = 50 } = {}) {
  const cap = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 200) : 50
  const { calls, outputs } = indexToolCalls(events)
  const names = toolNamesOf(events)
  const byCall = new Map()
  for (const event of events) {
    if (event?.type === 'tool/call') {
      const callId = event.data?.callId
      if (typeof callId === 'string' && calls.has(callId) && !byCall.has(callId)) byCall.set(callId, event)
    }
  }
  let re = null
  const source = String(pattern ?? '').trim()
  if (source !== '') {
    try { re = new RegExp(source) } catch { re = new RegExp(escapeRegExp(source)) }
  }
  const rows = []
  for (const [callId, call] of calls) {
    if (re && !re.test(call.command)) continue
    const event = byCall.get(callId)
    const output = outputs.get(callId)
    rows.push({
      callId,
      seq: call.callSeq,
      name: names.get(callId) ?? '',
      command: call.command,
      argsPreview: event ? argsPreviewOf(event) : '',
      outputBytes: output?.size ?? 0,
      outputPreview: output ? output.text.slice(0, SEARCH_PREVIEW_CHARS) : '',
      // Expanded view in the dialog: enough to read, capped so 100 rows cannot
      // blow up the wire (the export path keeps the full text).
      output: output ? output.text.slice(0, SEARCH_EXPANDED_CHARS) : '',
      outputTruncated: output ? output.text.length > SEARCH_EXPANDED_CHARS : false,
      hasOutput: output !== undefined,
    })
  }
  rows.sort((a, b) => a.seq - b.seq)
  return {
    total: calls.size,
    matched: rows.length,
    truncated: rows.length > cap,
    rows: rows.slice(0, cap),
  }
}

/** Escape a literal string for RegExp use. */
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * CLI `extract` equivalent: matched tool outputs ready to zip.
 *
 * @param {object[]} events
 * @param {{ pattern?: string, minSize?: number, maxOutputChars?: number, maxTotalChars?: number }} [options]
 */
export function exportToolOutputs(events, {
  pattern = '',
  minSize = 50,
  maxOutputChars = EXPORT_MAX_OUTPUT_CHARS,
  maxTotalChars = EXPORT_MAX_TOTAL_CHARS,
} = {}) {
  const floor = Number.isSafeInteger(minSize) && minSize > 0 ? minSize : 0
  const { pairs, matched, total } = extractToolOutputs(events, String(pattern ?? ''), { minSize: floor })
  const names = toolNamesOf(events)
  let budget = maxTotalChars
  let truncated = 0
  const rows = []
  for (const pair of pairs) {
    if (budget <= 0) { truncated++; continue }
    let text = pair.text
    if (text.length > maxOutputChars) {
      text = `${text.slice(0, maxOutputChars)}\n…（导出截断：原文 ${pair.text.length} 字符）`
      truncated++
    }
    if (text.length > budget) {
      text = text.slice(0, budget)
      truncated++
    }
    budget -= text.length
    rows.push({
      callId: pair.callId,
      name: names.get(pair.callId) ?? '',
      command: pair.command,
      size: pair.size,
      text,
    })
  }
  return { total, matched, exported: rows.length, truncated, rows }
}

/** CLI `file-history` equivalent: per-file version metadata (no content). */
export function fileHistory(events) {
  const { files } = replayFileHistory(events)
  return [...files.entries()].map(([path, versions]) => ({
    path,
    versions: versions.map((version) => ({
      seq: version.seq,
      time: version.time,
      kind: version.kind,
      tool: version.tool,
      hash: version.hash,
      size: version.size,
    })),
  })).sort((a, b) => a.path.localeCompare(b.path))
}

/**
 * CLI `file-diff` equivalent: diff two versions of one file.
 *
 * @param {object[]} events
 * @param {string} path
 * @param {number} fromSeq  version to diff FROM
 * @param {number} toSeq    version to diff TO
 */
export function diffFileVersions(events, path, fromSeq, toSeq) {
  const { files } = replayFileHistory(events)
  const versions = files.get(String(path)) ?? []
  const from = versions.find((version) => version.seq === Number(fromSeq))
  const to = versions.find((version) => version.seq === Number(toSeq))
  if (!from) return { ok: false, error: { code: 'from-version-not-found', message: `version ${fromSeq} of ${path} not found` } }
  if (!to) return { ok: false, error: { code: 'to-version-not-found', message: `version ${toSeq} of ${path} not found` } }
  const diff = diffLines(from.content, to.content)
  return {
    ok: true,
    path: String(path),
    from: { seq: from.seq, time: from.time, hash: from.hash, size: from.size },
    to: { seq: to.seq, time: to.time, hash: to.hash, size: to.size },
    added: diff.added,
    removed: diff.removed,
    lines: diff.lines,
  }
}

/** Re-export for host ops that want the raw pairing table. */
export { indexToolCalls, extractText, toolCommandOf }
