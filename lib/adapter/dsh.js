/**
 * dsh-simple-chat-edit — lib/adapter/dsh.js
 *
 * DSH platform adapter — implements the EventReader interface.
 *
 * Responsibility: read the full event stream from the DSH session file (session.jsonl.zstd) — reliable facts,
 * not dependent on the host's in-memory view (the DSH 2.0.3 host's event view may be sparse/windowed).
 *
 * When swapping architectures: the business layer (message-list.js/guards) needs zero changes; the new platform implements its own EventReader
 * (reads its own log format → the same generic event structure).
 */
// Session file location ($DSH_HOME/sessions → each $DSH_SESSION_BASES base/sessions → ~/.dsh/sessions; both file names
// are recognized, coexisting in the same directory takes the one with the newer mtime) converged into the single implementation in lib/platform/session-paths.js —
// previously this file and watchdog each carried a hardcoded copy, so the calibers were bound to diverge when the base generation changed.
import { sessionFilePath, activeSessionsRoot, listSessionFiles, workspaceAbbr } from '../platform/session-paths.js'
import { envCompat } from '../env-compat.js'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { readFileSync } from 'node:fs'
import { zstdDecompressSync } from 'node:zlib'

// The host (asar custom loader) may resolve bare specifiers into the profile's node_modules — where there is no
// dsh-log-contract; after the import fails readEventsFromFile silently returns null (the audit shows 0 events).
// Fallback: resolve the plugin's own dependency copy against this file's real path, then import via an absolute file URL.
let logContractPromise = null
function loadLogContract() {
  if (!logContractPromise) {
    logContractPromise = (async () => {
      try {
        const require = createRequire(import.meta.url)
        return await import(pathToFileURL(require.resolve('dsh-log-contract')).href)
      } catch {
        return await import('dsh-log-contract')
      }
    })()
  }
  return logContractPromise
}

// Built-in zstd JSONL reader: the host asar's @deepseek-ai/dsh-session version may lack foldSurface,
// making dsh-log-contract's peer import blow up outright. The built-in reader only depends on Node zlib, stable across host versions.
function parseSessionLogText(text) {
  const events = []
  let header = null
  for (const line of text.split('\n')) {
    if (!line) continue
    let rec
    try { rec = JSON.parse(line) } catch { continue }
    if (rec && rec.event) events.push(rec.event)
    else if (rec && typeof rec.type === 'string' && typeof rec.seq === 'number') events.push(rec)
    else if (!header && rec && typeof rec.id === 'string') header = rec
  }
  return { header, events }
}

function readSessionLogBuiltin(filePath) {
  const text = zstdDecompressSync(readFileSync(filePath)).toString('utf8')
  return parseSessionLogText(text)
}
// Official foldSurface: replay yields surface nodes exactly consistent with the writer's (replace inserts the marker,
// shadowing removes the shadowed nodes → nodes are not seq-monotonic; span computation must use it, otherwise start/end indexOf
// comes back not found/inverted → S4/S8 rejection → retraction deadlock). Provided by peerDep.
// deriveEventMessage is for true-host-caliber pricing (official token-meter's per-node price = 
// estimateMessage(deriveEventMessage(event)); see test/official-meter.js for the same formula).
import { deriveEventMessage } from '@deepseek-ai/dsh-session'
import { resolveFoldSurface } from './fold-surface.js'
// issue #8: generation-aware (prefer the old entry; fall back to @deepseek-ai/dsh-session-store when not found)
// Exported for rollback.js / checkpoint-restore.js to reuse: they must not statically import the kernel's
// `foldSurface` — since 0.2.3 that export has moved from @deepseek-ai/dsh-session to
// @deepseek-ai/dsh-session-store; a static import would SyntaxError directly at module link time,
// making the entire host fail to load ("does not provide an export named 'foldSurface'").
export const foldSurface = await resolveFoldSurface()
// In-repo mirror surface fold (reads both v0/v3 replace shapes, and recognizes v3's system/message surface events) —
// the fallback source of surface nodes when the host version is newer than the package version (an old dev package no longer computes empty).
import { applyForkmap, createForkmapState } from '../forkmap.js'

// ── Message projection (kernel @deepseek-ai/dsh-session 0.1.7-rc.2 onward) ────────────────────
// Basis: that package's README.zh.md "plugins use @messageProjection to declare the events they modify…… standalone constructors and
// `foldSurface(events, projections)` explicitly receives the handlers. The rebuild function passes the fold result's
// `projectedMessages` to `deriveEventMessage()`". Implementation: same package lib/index.js:
//   :486 `function foldSurface(events, projections = [])`
//   :422 `projections.find((item) => item.type === event.type)`
//   :437 an event type lacking a handler → throws (the set of types requiring handlers :141 = ['image/offload'])
//   :1561 `get messageProjections()` (SessionStore) = the host's public "all registered" entry
//   :496 return value `{ nodes, replacements, projectedMessages: Map<seq, message> }`
// Handler shape { type, project(event, { nodes, events, baseSeq, messages }) → Map }; instance see
// @deepseek-ai/dsh-compaction-image-offload lib/types/projection.js.
// The old kernel (dev package 0.1.0-rc.7 lib/index.js `function foldSurface(events)`) has neither
// ⇒ pass the second argument only when handlers are obtainable; otherwise take the original single-argument call (that branch behaves verbatim identically to before the change).
let sessionProjectionsStoreSource = null
/**
 * Inject the session registry where the "registered message projections" live (the adapter is a module-level singleton and cannot reach ctx itself;
 * called by the assembly point that holds ctx, see lib/rollback.js).
 * @param {Function|null} source - () => sessionStore|null
 */
export function setSessionProjectionsSource(source) {
  sessionProjectionsStoreSource = typeof source === 'function' ? source : null
}
/**
 * Read the registered message projections from the session registry; registry/entry absent (old kernel) or the read throws → null.
 * @param {object} [store] - the session registry (ctx.sessions)
 * @returns {Array|null}
 */
export function messageProjectionsOf(store) {
  try {
    const list = store?.messageProjections
    return Array.isArray(list) ? list : null
  } catch { return null }
}
/** The message projections registered in the current process (via the injected source; no source → null). */
export function sessionMessageProjections() {
  try { return messageProjectionsOf(sessionProjectionsStoreSource?.()) } catch { return null }
}
/**
 * Independent fold caliber: pass the registered message projection handlers explicitly to foldSurface.
 * Handler set empty/absent (the old kernel has no such parameter) → the original single-argument call (backward compatible, the fallback branch's behavior is unchanged).
 * @param {Function} fold - the kernel's foldSurface (tests may inject a fake implementation to capture the actual arguments)
 * @param {Array} events
 * @param {Array|null} projections
 */
export function foldSurfaceWithProjections(fold, events, projections) {
  return Array.isArray(projections) && projections.length > 0
    ? fold(events, projections)
    : fold(events)
}
// span semantics (state enumeration + round-head fallback/slicing rules) converged into a single-truth module —
// the adapter layer and the business layer (host-core/message-list) call the same implementation, no longer each writing a copy.
import {
  SPAN_STATUS, spanAt, spanOk, spanMiss,
  isRoundBoundaryEvent,
} from '../span-semantics.js'
// Cross-layer contract runtime validation (shape violation → a named error, not silent / not exploding strangely)
import { assertEventListShape, assertSpanShape, assertSpanResult, CONTRACT_VIOLATION } from './contract.js'
import { carrierContentText, isCarrierMarkerEvent } from '../marker-carrier.js'

// ── True-host caliber: surface nodes + official per-node pricing ─────────────────────────
// Trigger rule = the same formula as the host token-meter's measure().surfaceTokens:
//   Σ estimateMessage(deriveEventMessage(ev))  over the current surface nodes
// (desktop-host behavior basis). v3 session corpus
// surface 1,584 / surfaceTokens 906,089 (the old pricer could not price 10 of those system/message
// events; since 0.1.5 it can).
/**
 * Surface nodes of the in-repo mirror fold: replace shapes of both session formats (v0 three keys / v3 key names) are readable.
 * @param {Array} events
 * @returns {number[]}
 */
export function mirrorSurfaceNodeSeqs(events) {
  if (!Array.isArray(events) || events.length === 0) return []
  try {
    let state = createForkmapState()
    for (const ev of events) state = applyForkmap(state, ev)
    return state.nodes.map((n) => n.seq)
  } catch { return [] }
}

/**
 * Current surface node seqs. Prefer the official foldSurface (host same version); when the dev package is old and does not recognize v3's
 * `system/message` or `{startSeq,endSeq}` replace shapes, fall back to the in-repo mirror fold
 * (lib/forkmap.js#applyForkmap). Both fail → [] (fail-soft, the measurement path does not blow up).
 * @param {Array} events
 * @returns {number[]}
 */
export function surfaceNodeSeqs(events) {
  if (!Array.isArray(events) || events.length === 0) return []
  const folded = surfaceFoldOf(events)
  return folded ? folded.nodes : mirrorSurfaceNodeSeqs(events)
}

/**
 * Surface fold result (official foldSurface return value: { nodes, replacements, projectedMessages? }) —
 * goes through foldSurfaceWithProjections, passing the registered message projections explicitly. Empty surface / throw → null
 * (each caller is tolerant on its own: surfaceNodeSeqs takes the mirror fold; the threshold-file entry takes mirror fold + default pricing).
 * @param {Array} events
 * @returns {object|null}
 */
export function surfaceFoldOf(events) {
  if (!Array.isArray(events) || events.length === 0) return null
  try {
    const folded = foldSurfaceWithProjections(foldSurface, events, sessionMessageProjections())
    const nodes = folded?.nodes
    if (Array.isArray(nodes) && nodes.length > 0) return folded
  } catch { /* Old package does not recognize new-base events → caller mirror-folds */ }
  return null
}

/** Official pure pricing module (lazy-resolved; returns null on failure without throwing). Exported so scripts/tests reuse the same caliber. */
let officialEstimatePromise = null
export function officialEstimateModule() {
  officialEstimatePromise ??= (async () => {
    const { createRequire } = await import('node:module')
    const { pathToFileURL } = await import('node:url')
    const require = createRequire(import.meta.url)
    const entry = require.resolve('@deepseek-ai/dsh-token-meter')
    return import(new URL('./types/estimate.js', pathToFileURL(entry)).href)
  })().catch(() => null)
  return officialEstimatePromise
}

/**
 * True-host-caliber per-node pricing function: injected first (opts.priceNode = host tokenMeter assembly) →
 * official package resolution. Neither obtainable → null (the caller falls back to a corrected estimate and labels the caliber honestly, not passing itself off as the true caliber).
 * @param {{priceNode?:Function, estimateMessage?:Function, deriveMessage?:Function, projectedMessages?:Map<number,object>}} [opts]
 * @returns {Promise<((ev:object)=>number|null)|null>}
 */
export async function hostPriceNode(opts = {}) {
  if (typeof opts?.priceNode === 'function') return opts.priceNode
  const estimateMessage = typeof opts?.estimateMessage === 'function'
    ? opts.estimateMessage
    : (await officialEstimateModule())?.estimateMessage
  if (typeof estimateMessage !== 'function') return null
  const derive = typeof opts?.deriveMessage === 'function' ? opts.deriveMessage : deriveEventMessage
  // Official reader caliber: hand the fold result's projectedMessages to deriveEventMessage; only the projected messages
  // participate in pricing (kernel 0.1.7-rc.2 lib/index.js `deriveEventMessage(event, projectedMessages)`;
  // the old kernel's function has only 1 parameter ⇒ no projectedMessages here, the call shape matches pre-change).
  const projectedMessages = opts?.projectedMessages instanceof Map ? opts.projectedMessages : null
  return (ev) => {
    const message = projectedMessages ? derive(ev, projectedMessages) : derive(ev)
    return message === null || message === undefined ? 0 : estimateMessage(message)
  }
}

/**
 * seq → event lookup: prefer the array index (real session seq is contiguous from 0, index==seq); only when index and seq
 * disagree (heterogeneous test data / truncated reshuffle) lazily build a value index as fallback — correctness first, zero extra allocation on the hot path.
 */
function seqLookup(events) {
  let byValue = null
  return (seq) => {
    const direct = events[seq]
    if (direct !== undefined && direct?.seq === seq) return direct
    if (byValue === null) {
      byValue = new Map()
      for (const ev of events) {
        if (ev && typeof ev.seq === 'number' && !byValue.has(ev.seq)) byValue.set(ev.seq, ev)
      }
    }
    return byValue.get(seq)
  }
}
/** Find the DSH session file path (implementation in lib/platform/session-paths.js: candidate roots probed per workspace
 * for both file names). Keeps the same-name export: this file used to carry its own copy, the external reference surface is unchanged. */
export { sessionFilePath }

/**
 * Whether this is a real user input (round boundary) — excluding context/steering injections.
 * Implementation moved to lib/span-semantics.js (single truth) — previously host-core and
 * this file each carried a verbatim-identical copy; the two diverging means shadow-range divergence. Keeps the same-name export here (external compatibility).
 */
export const isRoundBoundary = isRoundBoundaryEvent

/**
 * DSH event reader: read all events from the file (generic event structure).
 * @returns {Promise<Array<{seq:number, type:string, turn?:number, data?:object, source?:object}>|null>}
 */
async function readEvents(sessionId) {
  const filePath = sessionFilePath(sessionId)
  return readEventsFromFile(filePath)
}

/** Read all events from a given file path (tests may inject the path; production goes through readEvents, which finds by base candidates).
 * A single edit/query operation reads multiple times in a row (span + file snapshot facts), each time
 *  full zstd decompression + JSON + foldSurface (1.37M events in seconds) → add a **process-level short cache** (one read shared
 *  within the same command; mtime+size verify the file is unchanged, invalidate on change, preventing torn reads against writes).
 *  The TTL is very short (300ms), only covering consecutive reads within a single command; it does not cache stale data across commands. */
const readCache = new Map() // filePath → { sig, events, at }
const READ_CACHE_TTL_MS = 300
const skippedLogged = new Set()   // Oversized files log only once (prevent screen flooding)
export async function readEventsFromFile(filePath) {
  try {
    if (!filePath) return null
    const { statSync } = await import('node:fs')
    // File signature (mtimeMs+size): writes change mtime/size → the cache auto-invalidates
    let sig = null
    let sizeBytes = null
    try {
      const st = statSync(filePath)
      sig = `${st.mtimeMs}:${st.size}`
      sizeBytes = st.size
    } catch { sig = 'unreadable' }
    // "No full read" hard rule (the single entry gate): every call site (boundary/summary/suite/unfold/measure) passes through here.
    // Over the limit ⇒ **do not call loadSessionLog** (no full read), return null (caller-safe: synonymous with "unreadable", downstream fail-soft).
    // The rich-semantics {skipped:true} is still given by the threshold-file entry's own entry gate (its consumers handle that shape).
    const capBytes = Number(envCompat('DSH_SIMPLE_CHAT_EDIT_MAX_SESSION_MB', 'DSH_RETRACE_MAX_SESSION_MB') ?? 512) * 1048576
    if (Number.isFinite(sizeBytes) && sizeBytes > capBytes) {
      if (!skippedLogged.has(filePath)) { skippedLogged.add(filePath); try { console.warn(`simple-chat-edit: 跳过超大件读取(${Math.round(sizeBytes / 1048576)}MB > ${Math.round(capBytes / 1048576)}MB),不整读`) } catch { /* log failures ignored */ } }
      return null
    }
    const hit = readCache.get(filePath)
    if (hit && hit.sig === sig && Date.now() - hit.at < READ_CACHE_TTL_MS) {
      return hit.events
    }
    let events
    try {
      events = readSessionLogBuiltin(filePath).events
    } catch (builtinError) {
      const { loadSessionLog } = await loadLogContract()
      const log = loadSessionLog(filePath)
      events = log.events.map((r) => r.event)
    }
    // Contract-as-runtime-assertion: the EventReader return-value shape is sampled at the **single entry**
    // (head/middle/tail; no O(n) assertions on million-scale logs). Shape drift (e.g. the log record wrapping changed, causing
    // undefined holes) is exposed here immediately, no longer letting downstream foldSurface blow up in strange ways.
    // Violations **must be thrown upward** (see the catch below): otherwise they are treated as "file unreadable" and silently degrade into the old
    // "history read-only" false alarm — exactly the misleading behavior we set out to eliminate.
    assertEventListShape(events, 'dshAdapter.readEvents')
    // Cache only valid reads (failures are not cached; retry next time)
    if (Array.isArray(events) && events.length > 0) {
      readCache.set(filePath, { sig, events, at: Date.now() })
      // Anti-bloat: clear when more than 32 files (a single command touches at most a few session files)
      if (readCache.size > 32) readCache.clear()
    }
    return events
  } catch (error) {
    // Contract violations are **programming/systemic errors** (not "this file cannot be read"); throw them up honestly:
    // the caller's try/catch logs and falls back to in-memory judgment, instead of disguising it as a missing file.
    if (error?.code === CONTRACT_VIOLATION) throw error
    return null
  }
}

/**
 * Compute the shadow range from all events (business logic, based on generic events, DSH-independent).
 *
 * **Returns an explicit status; no longer uses null to carry four semantics**.
 * The old implementation's null simultaneously meant ① target truly not found ② already shadowed ③ not yet persisted ④ replay failed —
 * callers could not distinguish, and could only recompute / guess from injected facts (host-core.spanMissKind).
 * Now returns `{ status, span, facts }` (SPAN_STATUS five states, see lib/span-semantics.js):
 *   - ok               → span available;
 *   - not-found        → the snapshot does not have this target (seq hole / event list unreadable);
 *   - already-shadowed → the target is in the log but an earlier replace removed it from the current surface (history read-only);
 *   - not-persisted    → the target is not yet persisted (just committed, the file snapshot does not have it yet; retryable);
 *   - replay-failed    → foldSurface replay failed (internal error; never pass off as "already shadowed").
 * facts = { fileMaxSeq, targetSeq, mode, nodes } (file snapshot facts, the same snapshot as the span).
 *
 * Fix: nodes are no longer collected in events order
 * (virtual nodes with increasing seq); instead **the official foldSurface replay yields the real surface nodes** —
 * the official replace inserts the marker (new seq) at the head of the shadow range and removes the shadowed nodes → nodes are not
 * seq-monotonic. The old algorithm computed the span assuming increasing seq; at write time indexOf(start/end) in the official nodes
 * could come back not found (target already shadowed) or inverted (startIdx>endIdx, marker insertion) → S4/S8 rejection →
 * retraction deadlock (evidence snapshot.
 * The new algorithm's nodes = the official foldSurface result → the span's start/end match the writer's exactly.
 *
 * Round-head fallback / tail slicing rules are now provided by spanAt in lib/span-semantics.js
 * (the same implementation as the business layer host-core) — this function only handles "read events + judge status + feed the rules".
 *
 * @param {Array} events - all events (generic format).
 * @param {number|string} target - seq or messageId.
 * @param {'round'|'tail'} [mode] - round = shadow the target's round; tail = shadow from the target round's head to the surface tail.
 * @returns {{status:string, span:object|null, facts:object}} explicit status result (see above).
 */
export function computeSpan(events, target, mode = 'round') {
  const numericTarget = typeof target === 'number' && Number.isSafeInteger(target) && target >= 0
  // ① Event list unreadable/empty: no snapshot evidence at all → not-found, and facts.fileMaxSeq = -1.
  //    (the caller's spanMissArgsOf does not pass down evidence-less results → the business layer judges by the in-memory view, 0.4.24 behavior unchanged)
  if (!Array.isArray(events) || events.length === 0) {
    return spanMiss(SPAN_STATUS.NOT_FOUND, { fileMaxSeq: -1, targetSeq: numericTarget ? target : -1, mode, nodes: 0 })
  }
  const at = seqLookup(events)
  // ② File snapshot facts: known max seq + the target's seq in the snapshot (one pass).
  //    Message id → seq takes the **last** occurrence (matching the old implementation; ids are unique, on duplicates the newest wins).
  let fileMaxSeq = -1
  let seq = numericTarget ? target : -1
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i]
    if (typeof ev?.seq === 'number' && ev.seq > fileMaxSeq) fileMaxSeq = ev.seq
    if (seq === -1 && typeof target === 'string') {
      const id = ev?.type === 'user/message' ? ev.data?.id : ev?.type === 'assistant/message' ? ev.data?.message?.id : undefined
      if (typeof id === 'string' && id === target) seq = ev.seq
    }
  }
  const facts = { fileMaxSeq, targetSeq: seq >= 0 ? seq : -1, mode, nodes: 0 }
  if (seq === -1) {
    // ③ The target cannot be located in the snapshot (message-id target):
    //    the file layer **cannot prove** whether it is "not yet persisted" or "does not exist at all" (the two causes are isomorphic in a pure file view)
    //    → give only the facts (fileMaxSeq + targetSeq = -1); the business layer judges with the in-memory seq it holds:
    //      in-memory seq beyond the snapshot's max seq = **evidence** of not-yet-persisted → retryable (message-pending);
    //      otherwise = the snapshot covers that stretch but lacks that id → an explicit not-found (see host-core.spanMissKind).
    // (The original implementation's blanket not-persisted was an evidence-less inference; it would report permanently nonexistent
    //     targets as "retryable".)
    //    Non-string target (invalid seq) = meaningless input → not-found.
    return spanMiss(SPAN_STATUS.NOT_FOUND, facts)
  }
  if (numericTarget && target > fileMaxSeq) return spanMiss(SPAN_STATUS.NOT_PERSISTED, facts)
  if (at(seq) === undefined) return spanMiss(SPAN_STATUS.NOT_FOUND, facts)
  // ④ Official foldSurface replay = the current surface matching the writer's (including the marker-insertion effect, excluding shadowed nodes)
  //    Explicitly carries the registered message projections; only logs containing projection events (e.g. image/offload) can be folded.
  let nodes
  try {
    const folded = foldSurfaceWithProjections(foldSurface, events, sessionMessageProjections())
    nodes = folded?.nodes
  } catch (error) {
    // Version-drift fallback: the package version is old (dev package 0.1.0-rc.7) and does not recognize new-base events (v3's
    // `system/message` surface events) or the v3 replace shape `{startSeq,endSeq}` (the old package reads
    // start/end → undefined) → use the in-repo mirror fold to get the same surface, instead of judging the whole class of new-base sessions
    // as replay-failed (which would make recall/edit/fold entirely unavailable on v3).
    // The fallback applies only to **version-drift signatures**: a corrupted numeric range (e.g. "invalid current range 5-3") still reports
    // REPLAY_FAILED — do not quietly fold real corruption into a "surface that looks normal" (write-path rules are not relaxed).
    const msg = String(error?.message ?? error)
    const versionDrift = /not surface-eligible|invalid current range (?:undefined|NaN)/i.test(msg)
    nodes = versionDrift ? mirrorSurfaceNodeSeqs(events) : null
    if (!Array.isArray(nodes) || nodes.length === 0) {
      // Replay failure is an **internal error**: the old implementation shared null with "target already shadowed" → the user saw "history read-only"
      // (misleading). Now explicit replay-failed; the caller reports an internal error (never passing it off as shadowed).
      // The same status is shared by two causes; **cause attribution** is done via facts.cause/message
      // (no new state added, to avoid spreading into the contract/frontend) — ① surface replay **throws** (this branch).
      return spanMiss(SPAN_STATUS.REPLAY_FAILED, {
        ...facts,
        cause: 'fold-surface-threw',
        message: msg.slice(0, 200),
      })
    }
  }
  if (!Array.isArray(nodes) || nodes.length === 0) {
    // ② Surface replay **succeeds but nodes are empty** (a legitimate empty surface) — same status as the throw, distinguished by cause='empty-surface'
    // + nodes=0 (when both only report "internal error" the cause cannot be told apart).
    return spanMiss(SPAN_STATUS.REPLAY_FAILED, { ...facts, nodes: 0, cause: 'empty-surface' })
  }
  facts.nodes = nodes.length
  const index = nodes.indexOf(seq)
  // ⑤ The target is in the log but not on the current surface → already shadowed by an earlier replace (fold/recall/compact)
  if (index === -1) return spanMiss(SPAN_STATUS.ALREADY_SHADOWED, facts)
  // ⑥ Single truth for the rules: round-head fallback / tail slicing / range segments are all given by spanAt (the same implementation as the business layer)
  const span = spanAt(nodes, index, {
    mode,
    isBoundary: (nodeSeq) => isRoundBoundaryEvent(at(nodeSeq)),
  })
  if (!span) return spanMiss(SPAN_STATUS.NOT_FOUND, facts)
  // Contract-as-runtime-assertion: the span structure the adapter produces is self-checked at the exit
  assertSpanShape(span, 'dshAdapter.computeSpan.span')
  return spanOk(span, facts)
}

/**
 * File-side "preceding user original text in the target's same round" — the only reliable source for the text regenerate
 * resends.
 *
 * Why it must be computed on the file side: the host's in-memory event view is a windowed/sparse view (with undefined holes),
 * and regenerate's in-memory "search forward for the nearest preceding user" would leap over holes (the hole is exactly that round's user) or leap over the
 * shadowed range, picking the user of an **earlier round** → wrong resend text + marker targetSeq pointing at the wrong round. The round span's
 * head point on the file's full events + official foldSurface nodes is exactly the target round's head user
 * (computeSpan's round mode searches forward for the isRoundBoundary landing point); taking the original text as a single point from there cannot cross rounds.
 *
 * Pure function (zero platform imports).
 * @returns {{seq: number, text: string}|null} span head point is not a round-boundary user (orphan reply: no user found
 *   forward; or non-round mode) → null (the caller handles it conservatively: never resend an earlier round's text).
 */
export function roundPromptOf(events, span, mode = 'round') {
  if (mode !== 'round' || !span || !Array.isArray(events)) return null
  const seq = span.start
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) return null
  const event = seqLookup(events)(seq)
  if (!isRoundBoundary(event)) return null
  const content = event.data?.content
  const text = Array.isArray(content)
    ? content.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('')
    : ''
  return { seq, text }
}

/**
 * computeSpan + file snapshot facts — **a single pass** yields the explicit status, the shadow span, and
 * "the file snapshot's known maximum seq / the target's seq in the snapshot". Callers (withFileSpan/http.js) handle it
 * by status (no longer guessing from null):
 *  - not-persisted    → target seq > the file snapshot's max seq (the file has not yet been flushed) → message-pending;
 *  - already-shadowed → the snapshot covers the target position but it is not on that surface → target-shadowed (read-only);
 *  - not-found        → the snapshot does not have this target → an explicit not-found;
 *  - replay-failed    → surface replay failed → internal error (never passing it off as "already shadowed").
 * Pure function (isomorphic with computeSpan, platform-independent; zero platform imports).
 *
 * Also carries back prompt = the original text of the round span's head-point user
 * (roundPromptOf). When the span hits, the caller injects it into args.regeneratePrompt — regenerate's
 * resend text / marker targetSeq are taken uniformly from the file side, no longer directly scanning the host's sparse events
 * (direct scanning would leap over holes and pick an earlier round's user, resending the wrong text).
 *
 * @returns {{status: string, span: object|null, facts: {fileMaxSeq: number,
 *   targetSeq: number, mode: string, nodes: number}, prompt: {seq: number, text: string}|null}}
 */
export function computeSpanProbe(events, target, mode = 'round', opts = {}) {
  const result = computeSpan(events, target, mode, opts)
  return { ...result, prompt: roundPromptOf(events, result.span, mode) }
}

/**
 * DSH adapter: EventReader implementation.
 * Reads the full events from the file (reliable facts), and provides shadow computation based on them.
 */
export const dshAdapter = {
  reader: { readEvents },
  /** Convenience: read events + compute shadow in one step (for index.js/http.js to inject args.span). */
  async spanFromFile(sessionId, target, mode = 'round') {
    const events = await readEvents(sessionId)
    return assertSpanResult(computeSpan(events, target, mode), 'dshAdapter.spanFromFile')
  },
  /**
   * Convenience: read events once, yielding both the span and the file snapshot facts. When status ≠ ok,
   * the caller (withFileSpan/http.js) injects args.spanStatus/spanFacts by status → host-core
   * distinguishes "committing (message-pending)", "truly shadowed (target-shadowed)", "not found (not-found)"
   * and "internal error (replay-failed)" — file flush lag no longer false-alarms "no longer in the active conversation".
   * probe.prompt = the **file-side original text** of the round span's head-point user
   * — regenerate's resend text / marker targetSeq are taken from here, not by directly scanning the host's sparse events.
   */
  async spanProbeFromFile(sessionId, target, mode = 'round', opts = {}) {
    const events = await readEvents(sessionId)
    return assertSpanResult(computeSpanProbe(events, target, mode, opts), 'dshAdapter.spanProbeFromFile')
  },
  /**
   * Compute the max step number within a turn from the file's full events (used for case ② marker step allocation).
   * Bypasses the host's windowed event view (the sparse in-memory view may not see all steps within a turn,
   * computing too small → the new step number conflicts with an existing step outside the window = step key conflict white screen).
   * Returns null on failure (the caller falls back to in-memory scanning).
   * @param {string} [filePath] optional: directly specify the session file path (test injection).
   */
}

// ─────────────────────────────────────────────────────────────────────────────
// Semantic session-identifier derivation — workspace createdAt ordinal + parent chain, same rules as the external tool
// session-identifier table generator (a fresh table, no conflicts).
// Session identifier = workspace 2 + ordinal 3 + parent workspace 2 + parent ordinal 3; root parent = FF000.
// Reads only session file frame 1 (header); the full ~110 sessions ≈ 30ms, lazy-loaded cache.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Workspace directory name → 2-letter abbreviation: implementation in `lib/platform/session-paths.js` (single truth;
 * the session-identifier-side implementation shares the same copy with this file's deriver, avoiding divergence when switching machines).
 */

/** Derive the session-identifier table: scan the active bases' workspace session headers, number them in createdAt order, including the parent chain. */
export async function deriveBadgeTable(opts = {}) {
  const readSessionHeader = (filePath) => readSessionLogBuiltin(filePath).header
  const root = opts.root ?? activeSessionsRoot()
  const rows = [] // { id, ws, createdAt, parent }
  for (const { workspace, file } of listSessionFiles(root)) {
    const header = readSessionHeader(file)
    if (!header || typeof header.id !== 'string') continue
    rows.push({
      id: header.id,
      ws: workspaceAbbr(workspace),
      createdAt: header.createdAt ?? 0,
      parent: typeof header.parentSession === 'string' ? header.parentSession : null,
    })
  }
  // Sort by createdAt within the workspace → ordinal (consistent with the session-identifier table generator)
  const byWs = {}
  for (const r of rows) (byWs[r.ws] ??= []).push(r)
  const seqOf = new Map() // sessionId → { ws, seq }
  for (const ws of Object.keys(byWs)) {
    byWs[ws].sort((a, b) => a.createdAt - b.createdAt)
    byWs[ws].forEach((r, i) => seqOf.set(r.id, { ws, seq: i + 1 }))
  }
  const WS = 2
  const SEQ = 3
  const pad = (n) => String(n).padStart(SEQ, '0')
  const codes = {}
  for (const r of rows) {
    const self = seqOf.get(r.id)
    if (!self) continue
    const selfCode = `${self.ws}${pad(self.seq)}`
    const parentInfo = r.parent ? seqOf.get(r.parent) : null
    codes[r.id] = parentInfo
      ? `${selfCode}${parentInfo.ws}${pad(parentInfo.seq)}`
      : `${selfCode}FF${'0'.repeat(SEQ)}`
  }
  return codes
}

let deriveCache = null
let derivePromise = null

/** Semantic session identifier (derived): lazy-loaded cache; returns null when the session is not in the table (e.g. deleted / newly added but not yet scanned). */
export async function semanticBadgeOf(sessionId) {
  const id = String(sessionId ?? '')
  if (deriveCache !== null) return deriveCache[id] ?? null
  derivePromise ??= deriveBadgeTable().then((codes) => {
    deriveCache = codes
    return codes
  }).catch(() => {
    deriveCache = {}
    return deriveCache
  })
  const codes = await derivePromise
  return codes[id] ?? null
}

/** Refresh the derivation cache (call after a session is created/deleted, in the background). */
export function invalidateBadgeDerive() {
  deriveCache = null
  derivePromise = null
}
