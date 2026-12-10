/**
 * dsh-simple-chat-edit — lib/span-semantics.js
 *
 * The **single source of truth** for "shadow range (span)" semantics:
 *
 * 1. **Explicit status enum (SPAN_STATUS)** — replaces the overload of "returning null carrying four meanings":
 *    in the old implementation `computeSpan` returning null simultaneously meant ① target truly not found ② already shadowed
 *    ③ not yet persisted ④ replay failed — callers could only guess (or recompute) to distinguish, and cross-layer decisions
 *    (host-core's spanMissKind) therefore depended on the implicit convention of "fact injection + in-memory fallback."
 *    Now the four reasons each have an explicit status; decision = read the status, no more guessing from null.
 *
 * 2. **Single implementation of shadow range rules (spanAt/spanForSeq)** — the business layer
 *    (host-core / message-list) and the adapter layer (adapter/dsh) previously **each wrote their own** slicing rules
 *    (round-start fallback position, tail slicing); the semantics would sooner or later fork (audit: "preview and write will sooner or later mismatch").
 *    Now the rules of both layers converge to this one file; the two layers only provide "node sequence + round boundary predicate":
 *      - Node sequence: adapter layer = official foldSurface nodes (full file replay);
 *        business layer = host in-memory surface.nodes or active message seq after projection;
 *      - Round boundary predicate: adapter layer/event shape = isRoundBoundaryEvent (real user input,
 *        excluding context/steering injection); business layer message shape = role==='user'
 *        (the message layer has no source dimension).
 *    The rules here are **position-segment semantics** (platform-independent): input is position order, output is position segment.
 *
 * Mode semantics (single authoritative definition, shared by both layers):
 *   - round: shadow "the round containing the target" = [target round start .. target round end (before the next round boundary)] —
 *     edit/regenerate semantics (input + its reply roll back together);
 *   - tail : shadow "target's round start .. end of node sequence" — delete/restart semantics
 *     (any position within the target round rolls back to round start, preventing orphan input; shadows all the way to the tail);
 * @public-note:start
 * - range: shadow [startSeq .. endSeq] contiguous position segment — completion block (capability).
 *   The range **does not split tool pairs**: `tool/call` and its paired `tool/result` (kernel wording = same turn +
 *   same step + callId) must go in and out together (see expandRangeForToolPairs) — otherwise the surface would keep
 *   "result without call / call without result," and the prewrite guard rejects per W1 (strict endpoint
 *   INVALID_REQUEST).
 * @public-note:end
 *   **Both modes share the same round-start fallback rule** (this is the fork point the audit pointed out: the business layer's tail once
 *   sliced from the target's own position to the tail, while the adapter layer's tail fell back to round start → two results for the same input).
 *
 * Pure module: zero imports, zero platform dependencies (can be inlined into the dynamic plugin realm; isomorphic for browser/Node).
 */

/**
 * Explicit statuses for the shadow computation result.
 *
 * | Status             | Meaning                                             | Caller semantics            |
 * |------------------|--------------------------------------------------|-----------------------|
 * | ok               | span found                                        | use the span to write the shadow        |
 * | not-found        | target not in the snapshot (seq gap / event list unreadable)   | explicit not-found error |
 * | already-shadowed | target is in the log but an earlier replace moved it out of the current surface     | target-shadowed (read-only) |
 * | not-persisted    | target not yet persisted (just committed, file snapshot doesn't have it yet)          | message-pending (retryable)|
 * | replay-failed    | surface replay (foldSurface) failed — internal error, not a user issue  | internal error (never masquerade as shadow) |
 */
export const SPAN_STATUS = Object.freeze({
  OK: 'ok',
  NOT_FOUND: 'not-found',
  ALREADY_SHADOWED: 'already-shadowed',
  NOT_PERSISTED: 'not-persisted',
  REPLAY_FAILED: 'replay-failed',
})

/** Shadow modes (semantics in the file header).
 * @public-note:start
 * range is an extension capability (not provided at the public layer).
 * @public-note:end
 */
export const SPAN_MODE = Object.freeze({
  ROUND: 'round',
  TAIL: 'tail',
  RANGE: 'range', // @public-note-line
})

/** Whether the value is a legal status (for contract validation; no dependencies pulled in). */
export function isSpanStatus(value) {
  return value === SPAN_STATUS.OK || value === SPAN_STATUS.NOT_FOUND ||
    value === SPAN_STATUS.ALREADY_SHADOWED || value === SPAN_STATUS.NOT_PERSISTED ||
    value === SPAN_STATUS.REPLAY_FAILED
}

/**
 * Round boundary predicate (event shape, single source of truth) — only real user input is a round boundary.
 *
 * At runtime, injected context/steering also appends `user/message` (source.kind !== 'user',
 * e.g. environment snapshots); they **must not** split an exchange round, otherwise the shadow range would treat injected nodes as round start.
 * @param {{type?:string, data?:{source?:{kind?:string}}}} event
 */
export function isRoundBoundaryEvent(event) {
  return event?.type === 'user/message' && event?.data?.source?.kind === 'user'
}

/**
 * Target position → round start position (search backward for the nearest round boundary; if none found, stay at the target's own position).
 * Single implementation: shared by the business layer's and adapter layer's round/tail (the audit's item-2 fork point is exactly this rule).
 */
export function roundStartIndex(nodes, index, isBoundary) {
  for (let i = index; i >= 0; i--) {
    if (isBoundary(nodes[i])) return i
  }
  return index
}

/** Round start position → round end position (search forward for the position before the next round boundary; if none, to the end of the sequence). */
export function roundEndIndex(nodes, startIndex, isBoundary) {
  for (let i = startIndex + 1; i < nodes.length; i++) {
    if (isBoundary(nodes[i])) return i - 1
  }
  return nodes.length - 1
}

/* @public-note:start */
/**
 * Tool pair pairing key (**single source of truth** for the kernel wording; verbatim basis @deepseek-ai/dsh-session
 * 0.1.7-rc.2, actual install location =
 * `neutral/profiles/desktop/node_modules/dsh-simple-chat-edit/node_modules/@deepseek-ai/dsh-session/lib/`):
 *
 *   - `lib/invariant.js`  `case "tool/call":` → `requireOpenStep(trace,
 *     "tool/call", event.data.turn, event.data.step, fail)` +
 *     `pendingCalls = { kind: "add", callId: event.data.callId }`;
 *   - `lib/invariant.js`  `case "tool/result":` → `requireOpenStep(trace,
 *     "tool/result", event.data.turn, event.data.step, fail)` +
 *     `const callId = event.data.message.source.callId;` +
 *     `if (!trace.pendingCalls.has(callId) && !syntheticNotStarted) fail(\`tool/result
 *     for ${callId} with no prior tool/call in this step\`)`;
 *   - `lib/invariant.js`  `case "step/end":` → `pendingCalls = { kind: "clear" }`
 *     (the to-be-paired set is **cleared per step** ⇒ pairing scope = the same open step);
 *   - `lib/index.js`    runtime with the same wording (`step/end` → `pendingCalls.clear()`;
 *     `tool/result` → `pendingCalls.delete(event.data.message.source.callId)`).
 *
 * ⇒ Pairing key = **turn + step + callId**; `callId` values: call side `data.callId`,
 * result side `data.message.source.callId`. Fields not whole (missing turn/step) means no pairing —
 * consistent with the kernel `requireOpenStep`'s rejection (no guessing, no loosening by naming).
 * The synthetic result `TOOL_NOT_STARTED` (`lib/invariant.js`) is kernel-exempt; this function does not special-case it:
 * when it has no preceding call, there is naturally nothing to expand (never invent seq out of thin air).
 *
 * @param {object} event - event payload (`{type,data}`; may be undefined/gap).
 * @returns {{side:'call'|'result',callId:string,key:string}|null}
 */
export function toolPairOf(event) {
  const type = event?.type
  if (type !== 'tool/call' && type !== 'tool/result') return null
  const turn = event.data?.turn
  const step = event.data?.step
  const callId = type === 'tool/call' ? event.data?.callId : event.data?.message?.source?.callId
  if (typeof callId !== 'string' || callId === '') return null
  if (!Number.isSafeInteger(turn) || !Number.isSafeInteger(step)) return null
  return { side: type === 'tool/call' ? 'call' : 'result', callId, key: `${turn}/${step}/${callId}` }
}

/**
 * callId of the tool-call block in `assistant/message` (the kernel **runtime** wire pairing wording:
 * `lib/index.js` `for (const block of event.data.message.content) if
 * (block.type === "tool-call") pendingCalls.set(block.id, { step: event.data.step })`,
 * paired with `lib/index.js`'s `pendingCalls.delete(event.data.message.source.callId)`).
 * This is also the pairing source of the prewrite guard W1 (`dsh-log-contract/lib/checks.js,767-784`) —
 * the guard only counts assistant tool-calls as pending; `tool/call` events don't count.
 *
 * @param {object} event
 * @returns {string[]} list of tool-call block ids (non-assistant / no blocks → []).
 */
export function assistantToolCallIdsOf(event) {
  if (event?.type !== 'assistant/message') return []
  const content = event.data?.message?.content
  if (!Array.isArray(content)) return []
  const ids = []
  for (const block of content) {
    if (block?.type === 'tool-call' && typeof block.id === 'string' && block.id !== '') ids.push(block.id)
  }
  return ids
}

/** Kernel wire pairing key (assistant tool-call and tool/result with same step + same callId). */
function wirePairKeyOf(step, callId) {
  return Number.isSafeInteger(step) ? `${step}:${callId}` : `?:${callId}`
}

/**
 * "Don't split tool pairs" range stabilization: **iteratively expand** the position segment [startPos..endPos]
 * until no tool pair covers only one side of the pairing.
 *
 * Constraints:
 *   - `tool/call` ↔ `tool/result` with the same turn+step+callId (kernel invariant wording,
 *     see `toolPairOf`); **including one side ⇒ must include the other side at the same time** (expand positions toward the corresponding direction).
 *   - When `options.pairAssistantTools === true`, one more rule: assistant/message's
 *     tool-call block ↔ `tool/result` with the same step+callId (kernel runtime wording =
 *     guard W1's wire wording). Default false ⇒ strictly only the tool/call pairing from the requirement.
 *
 * Expansion semantics:
 *   - Expansion goes only to **the paired event's own position** (the range remains a contiguous position segment), not swallowing unrelated rounds;
 *     expansion may bring in new tool pairs ⇒ loop until stable (lo only decreases / hi only increases, guaranteed to converge).
 *   - The other side doesn't exist in the current surface (not persisted / already shadowed / synthetic `TOOL_NOT_STARTED`) ⇒
 *     nothing to expand, return as-is (never invent seq out of thin air).
 *   - No `eventOf` (caller can't get the event payload) ⇒ return as-is — the caller's old behavior is byte-for-byte unchanged.
 *
 * @param {number[]} nodes - surface node seq (position order, not seq-monotonic).
 * @param {number} startPos - range start position (inclusive).
 * @param {number} endPos - range end position (inclusive).
 * @param {(seq:number)=>object|undefined} [eventOf] - seq → event payload.
 * @param {{pairAssistantTools?:boolean}} [options]
 * @returns {{startPos:number,endPos:number}} stabilized position segment (invalid input returned as-is).
 */
export function expandRangeForToolPairs(nodes, startPos, endPos, eventOf, options = {}) {
  const stable = { startPos, endPos }
  if (!Array.isArray(nodes) || nodes.length === 0) return stable
  if (!Number.isInteger(startPos) || !Number.isInteger(endPos)) return stable
  if (startPos < 0 || endPos < startPos || endPos >= nodes.length) return stable
  if (typeof eventOf !== 'function') return stable
  const pairAssistant = options?.pairAssistantTools === true

  // ① Pre-index: each side takes only the **first** occurrence position (duplicate callId is a pathological log; don't race with the kernel's
  //    single-value pendingCalls semantics; first occurrence = the earliest legal pairing point in surface position order).
  const first = (map, key, pos) => { if (!map.has(key)) map.set(key, pos) }
  const kernelCall = new Map()
  const kernelResult = new Map()
  const wireAssistant = new Map()
  const wireResult = new Map()
  for (let i = 0; i < nodes.length; i++) {
    const event = eventOf(nodes[i])
    if (!event) continue
    const pair = toolPairOf(event)
    if (pair) {
      if (pair.side === 'call') first(kernelCall, pair.key, i)
      else {
        first(kernelResult, pair.key, i)
        if (pairAssistant) first(wireResult, wirePairKeyOf(event.data?.step, pair.callId), i)
      }
      continue
    }
    if (pairAssistant) {
      for (const id of assistantToolCallIdsOf(event)) first(wireAssistant, wirePairKeyOf(event.data?.step, id), i)
    }
  }

  // ② Pair groups: positions within a group must go in and out together (a constraint only exists with at least two positions).
  const groups = new Map()
  const groupsByPos = new Map()
  const link = (groupKey, pos) => {
    if (typeof pos !== 'number') return
    let set = groups.get(groupKey)
    if (!set) { set = new Set(); groups.set(groupKey, set) }
    set.add(pos)
    const list = groupsByPos.get(pos)
    if (list) { if (!list.includes(groupKey)) list.push(groupKey) } else groupsByPos.set(pos, [groupKey])
  }
  for (const [key, pos] of kernelCall) link(`k:${key}`, pos)
  for (const [key, pos] of kernelResult) link(`k:${key}`, pos)
  if (pairAssistant) {
    for (const [key, pos] of wireAssistant) link(`w:${key}`, pos)
    for (const [key, pos] of wireResult) link(`w:${key}`, pos)
  }

  // ③ Iterate to stable: scan the current segment; any group with one member in the segment pulls the whole group into the segment (lo only decreases / hi only increases).
  let lo = startPos
  let hi = endPos
  let changed = true
  while (changed) {
    changed = false
    for (let i = lo; i <= hi; i++) {
      const keys = groupsByPos.get(i)
      if (!keys) continue
      for (const key of keys) {
        for (const pos of groups.get(key)) {
          if (pos < lo) { lo = pos; changed = true } else if (pos > hi) { hi = pos; changed = true }
        }
      }
    }
  }
  return { startPos: lo, endPos: hi }
}
/* @public-note:end */

/** Position segment [startPos..endPos] → span structure (empty segment → null). */
export function spanSliceOf(nodes, startPos, endPos) {
  const shadowedSeqs = nodes.slice(startPos, endPos + 1)
  if (shadowedSeqs.length === 0) return null
  return {
    start: shadowedSeqs[0],
    end: shadowedSeqs[shadowedSeqs.length - 1],
    shadowedSeqs,
  }
}

/**
 * Shadow range rules (single implementation) — given the node sequence and target **position**, produce the position segment per mode.
 * @param {Array<number>} nodes - current surface's node seq (position order, not seq-monotonic).
 * @param {number} index - target's position in nodes.
 * @param {object} [options]
 * @param {'round'|'tail'} [options.mode='round'] - semantics in the file header.
 * @param {(node:number)=>boolean} [options.isBoundary] - round boundary predicate (judged by node seq).
 * @public-note:start
 * @param {number} [options.endSeq] - range mode's interval end seq (must be a node).
 * @param {(seq:number)=>object|undefined} [options.eventOf] - seq → event payload;
 *   when **given**, the range segment is stabilized per "don't split tool pairs" (expandRangeForToolPairs);
 *   default (old callers) ⇒ keep the old range byte-for-byte.
 * @param {boolean} [options.pairAssistantTools] - during stabilization, additionally include
 *   assistant/message's tool-call block ↔ tool/result (guard W1's wire wording; default false).
 * @public-note:end
 * @returns {{start:number,end:number,shadowedSeqs:number[]}|null}
 */
export function spanAt(nodes, index, options = {}) {
  const { mode = SPAN_MODE.ROUND, isBoundary = () => false /* @public-note:start */, endSeq, eventOf, pairAssistantTools /* @public-note:end */ } = options
  if (!Array.isArray(nodes) || nodes.length === 0) return null
  if (!Number.isInteger(index) || index < 0 || index >= nodes.length) return null
  /* @public-note:start */
  if (mode === SPAN_MODE.RANGE) {
    const endIndex = endSeq === undefined ? index : nodes.indexOf(endSeq)
    if (endIndex === -1 || index > endIndex) return null
    // Range doesn't split tool pairs: including the tool/call or tool/result side ⇒ iteratively expand so the paired side is also in the segment.
    const stable = expandRangeForToolPairs(nodes, index, endIndex, eventOf, { pairAssistantTools })
    return spanSliceOf(nodes, stable.startPos, stable.endPos)
  }
  /* @public-note:end */
  // round/tail share the round-start fallback; the two differ only in "where to end"
  const startPos = roundStartIndex(nodes, index, isBoundary)
  const endPos = mode === SPAN_MODE.TAIL
    ? nodes.length - 1
    : roundEndIndex(nodes, startPos, isBoundary)
  return spanSliceOf(nodes, startPos, endPos)
}

/** Target seq → span (target not found in the node sequence → null; unified entry for both layers). */
export function spanForSeq(nodes, seq, options = {}) {
  if (!Array.isArray(nodes)) return null
  const index = nodes.indexOf(seq)
  if (index === -1) return null
  return spanAt(nodes, index, options)
}

/** Success result (unified structure; callers don't assemble bare objects). */
export function spanOk(span, facts) {
  return { status: SPAN_STATUS.OK, span, facts }
}

/** Failure result (status explicit; span is always null, no more letting null carry multiple meanings). */
export function spanMiss(status, facts) {
  return { status, span: null, facts }
}

/**
 * Computation result → business-layer decision input (args.spanStatus / args.spanFacts).
 *
 * Only pass down when **the file side truly has snapshot evidence** (fileMaxSeq >= 0): when the file is unreadable there is no evidence;
 * hand back to the business layer to decide per the in-memory view (behavior from 0.4.24 and earlier, unchanged).
 * @returns {{spanStatus:string, spanFacts:object}|null} null = no need to pass down / caller decides on its own
 */
export function spanMissArgsOf(result) {
  if (!result || typeof result !== 'object') return null
  if (result.status === SPAN_STATUS.OK || result.span) return null
  const facts = result.facts
  if (!facts || typeof facts.fileMaxSeq !== 'number' || facts.fileMaxSeq < 0) return null
  return { spanStatus: result.status, spanFacts: facts }
}

/** One-line summary for the log (span length / status + snapshot facts). */
export function describeSpanResult(result) {
  if (!result || typeof result !== 'object') return 'no-result'
  const facts = result.facts ?? {}
  const tail = `targetSeq=${Number.isSafeInteger(facts.targetSeq) ? facts.targetSeq : -1},fileMaxSeq=${Number.isSafeInteger(facts.fileMaxSeq) ? facts.fileMaxSeq : -1}`
  if (result.status === SPAN_STATUS.OK) {
    const n = Array.isArray(result.span?.shadowedSeqs) ? result.span.shadowedSeqs.length : 0
    return `${SPAN_STATUS.OK}:${n} seqs(${tail})`
  }
  return `${result.status}(${tail})`
}
