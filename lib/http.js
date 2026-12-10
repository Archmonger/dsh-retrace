/**
 * dsh-simple-chat-edit — HTTP route aggregation for `/api/plugins/simple-chat-edit/*`.
 *
 * Serves both the published-client transports and the versioning surface:
 *
 *   POST /api/plugins/simple-chat-edit/{recall|editAndResend|regenerate}
 *     — the L1 editor ops (unchanged wire shape from 0.2.x).
 *   GET  /api/plugins/simple-chat-edit/versions?sessionId=
 *     — live projection snapshot (HTTP fallback channel; the push channel is
 *       `session/projection` frames via dsh-host-apiproxy).
 *   GET  /api/plugins/simple-chat-edit/forkmap?sessionId=
 *     — the fork-map projection snapshot (branch topology, P2.1; same
 *       push-frame + HTTP fallback dual channel as /versions).
 *   GET  /api/plugins/simple-chat-edit/event?sessionId=&seq=&before=&after=
 *     — one event + context window (sessionQuery.readEvent, lazy reads).
 *   GET  /api/plugins/simple-chat-edit/surface?sessionId=
 *     — current model surface (sessionQuery.readSurface).
 *   POST /api/plugins/simple-chat-edit/rollback/preview
 *     — dry-run: messages removed + artifact actions (no side effects).
 *   POST /api/plugins/simple-chat-edit/rollback
 *     — execute the rollback ({sessionId, versionId, scope}); the outcome carries
 *       `undoId`/`undoExpiresInMs` when the overwritten bytes were captured.
 *   POST /api/plugins/simple-chat-edit/rollback/undo
 *     — undo one rollback ({sessionId, undoId}); partial failures keep the ticket.
 *   GET  /api/plugins/simple-chat-edit/git/status?sessionId=
 *     — repo detection + HEAD + dirty (timeline git banner).
 *   POST /api/plugins/simple-chat-edit/git/init
 *     — one-click git init for a non-repository workspace (user-confirmed).
 *   GET  /api/plugins/simple-chat-edit/doctor?sessionId=
 *     — compression pre-check: scan for token-meter-breaking turn-null markers
 *       (B1, regression root cause 3) — read-only.
 *   GET  /api/plugins/simple-chat-edit/snapshot?sessionId=&versionId=&path=
 *     — read one version's snapshot content (rollback preview / detail).
 *   GET|POST /api/plugins/simple-chat-edit/runningState[?sessionId=]
 * — close guard V2: all-session running list { running: [...] } (or single-session
 *       runningState) — the sync-read cache source for the client beforeunload block
 *       (pure read, reuses lib/close-guard.js runningSessions).
 *       The all-session shape also carries the host carrier surface `{ surface, quitVeto }`
 *       (external issue #1: desktop tray-exit deadlock). surface is decided by the
 *       **host** from request headers + host traces (lib/close-guard.js pageSurfaceOf);
 *       the client arms the native beforeunload gate only when quitVeto === true —
 *       desktop Electron pages report false: the exit entry point varies by Desktop
 *       version/platform; on versions that go through beforeunload (the externally
 *       reported 0.9.0) the veto is silently swallowed by the shell and exit hangs;
 *       on versions that don't (2.0.9's requestQuit → app.exit) that gate was a no-op
 *       anyway.
 *
 * Per  the client carries its localStorage config on every
 * request as `x-simple-chat-edit-config: {"versioning":bool,"git":bool,
 * "retentionLimit":n}` (the retired `x-retrace-config` header is still honored);
 * the host honors it per request and does not persist
 * it. A missing/malformed header falls back to the plugin defaults.
 *
 * Security boundary (Phase 1; designed from the adversarial audit of external fork
 * 0.4.79/0.4.82, rewritten in this repo's style):
 *   · Routes have no auth ⇒ the only real boundary is "comes from loopback": socket
 *     peer + Host double-check (lib/request-guard.js). When a browser sends Origin it
 *     must also be **same-origin** with Host, otherwise DNS-rebinding / cross-site
 *     pages can slip in on the assumption that "Host and Origin always match". Any
 *     check failing ⇒ 403 fail-closed; tunnel/LAN needs explicit
 *     `DSH_SIMPLE_CHAT_EDIT_ALLOW_REMOTE=1`.
 *   · The `prewrite` guard is **host-only**: `prewrite:false` written in a client
 *     header is always ignored (otherwise a client could disable pre-write
 *     validation itself); only the host side can turn it off with
 *     `DSH_SIMPLE_CHAT_EDIT_PREWRITE=0`.
 *   · The fold endpoint requires a **raw safe-integer** range (isFoldRange);
 *     invalid ⇒ 400. A caller-supplied `span` is always ignored; the host recomputes
 *     it from the session log (blocks forged shadow ranges).
 */
import { createEditorApi } from './host-core.js'
import { envCompat } from './env-compat.js'
import { dshAdapter } from './adapter/dsh.js'
// Request boundary: loopback peer / Host loopback / Origin same-origin / fold raw-integer range / span recomputed host-side
import { isFoldRange, isLoopbackRequest, originAllowed, remoteAllowed, withoutClientSpan } from './request-guard.js'
// span explicit status → business-layer decision input (same handling as the index.js harness entry)
import { spanMissArgsOf } from './span-semantics.js'
import { runningSessions, sessionRunningState, guardSurfaceOf } from './close-guard.js'
import { latestByBoundary, readSummaries, renderSummariesMarkdown } from './summary-store.js'
import { boundaryTreeOf } from './boundary-tree.js'

/**
 * Current HTTP route prefix. The host registers the handler under BOTH this
 * prefix and the legacy `/api/plugins/retrace` one (see index.js), so clients
 * built against either name keep working; the op is derived from the LAST path
 * segment, so the dispatch itself is prefix-agnostic.
 */
export const ROUTE_PREFIX = '/api/plugins/simple-chat-edit'
/** Retired prefix kept as a served alias so pre-rename clients still resolve. */
export const LEGACY_ROUTE_PREFIX = '/api/plugins/retrace'
const MAX_BODY_BYTES = 64 * 1024
/** Ops whose span is computed host-side; a caller-supplied span is always dropped. */
const SPAN_OPS = new Set(['recall', 'editAndResend', 'regenerate', 'fold', 'deleteMessage', 'rewriteReply'])

/**
 * Host-side defaults. `prewrite` is HOST-ONLY: the request header can neither
 * enable nor disable the marker guard any more (a client that can turn the
 * guard off defeats the whole point of the pre-write validation). The host
 * operator opts out with `DSH_SIMPLE_CHAT_EDIT_PREWRITE=0` (legacy
 * `DSH_RETRACE_PREWRITE` still honored via envCompat).
 */
export const DEFAULT_CONFIG = {
  versioning: true,
  git: true,
  retentionLimit: 50,
  prewrite: envCompat('DSH_SIMPLE_CHAT_EDIT_PREWRITE', 'DSH_RETRACE_PREWRITE') !== '0',
  summary: false,
}

/**
 * Parse the config request header (tolerant of garbage). Reads the CURRENT
 * `x-simple-chat-edit-config` header first and falls back to the retired
 * `x-retrace-config` header so a pre-rename client still delivers its config.
 * @param headers - The incoming request headers object.
 */
export function parseSimpleChatEditConfig(headers) {
  const raw = headers?.['x-simple-chat-edit-config'] ?? headers?.['x-retrace-config']
  const config = { ...DEFAULT_CONFIG }
  if (typeof raw !== 'string' || raw.length === 0) return config
  try {
    const parsed = JSON.parse(raw)
    if (typeof parsed.versioning === 'boolean') config.versioning = parsed.versioning
    if (typeof parsed.git === 'boolean') config.git = parsed.git
    if (Number.isInteger(parsed.retentionLimit) && parsed.retentionLimit > 0) {
      config.retentionLimit = parsed.retentionLimit
    }
    // `prewrite` intentionally NOT read from the header: the marker guard is
    // host-only (see DEFAULT_CONFIG).
    // OPT-IN (default off): the LLM boundary summary. Off ⇒ no call, no artifact.
    if (typeof parsed.summary === 'boolean') config.summary = parsed.summary
  } catch {
    // malformed header → defaults
  }
  return config
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

/**
 * Error path — never silent. The wire keeps only code/message (+details), so
 * without this log an internal TypeError disappeared into a clean host log:
 * that is how the "cannot recall / cannot edit" regression stayed hidden.
 * @param {object} res
 * @param {unknown} error
 * @param {(line: string) => void} [log]
 */
function sendError(res, error, log = () => {}) {
  try {
    const message = error instanceof Error ? error.message : String(error)
    const stack = error instanceof Error && typeof error.stack === 'string' ? error.stack : '(no stack)'
    const code = error && typeof error.code === 'string' ? error.code : 'internal'
    log(`simple-chat-edit: http error [${code}] ${message}\n${stack}`)
  } catch { /* logging must never break the response */ }
  sendJson(res, 200, {
    ok: false,
    error: {
      // Triage info carried by editorError (messageId/seq) passes through to the wire (same op envelope)
      ...(error && typeof error.details === 'object' && error.details ? error.details : {}),
      code: error && typeof error.code === 'string' ? error.code : 'internal',
      message: error instanceof Error ? error.message : String(error),
    },
  })
}

/** Route one request. `seam` is the versioning seam (lib/versioning.js). */
export function createSimpleChatEditHttpHandler(ctx, { sessions, agents, seam, rollback, hooks = {}, log = () => {}, extraOps = {} }) {
  // extraOps = ops the client half uses but that are **not on the editor API**
  // (title-related: sessionBadge / badgeMap and other read-only interfaces). Real
  // regression: these ops were once wired only to the harness while the App goes
  // over HTTP ⇒ client callOp('badgeMap') got **404**.
  //
  // ⚠️ **Do NOT** spread extraOps into api: over in index.js it is a **late binding**
  // ("declare the holder first, then write into it unconditionally from a deeper
  // closure" — `extraOpsHolder`). Copying early would only copy the empty object as
  // it stood then; the late assignment would never arrive ⇒ at dispatch time take it
  // on the spot from the **same object reference** (`extraOps[op]`).
  const api = createEditorApi(ctx, sessions, agents, log, hooks)

  function handleVersions(req, res, sessionId, config) {
    seam.setConfig(sessionId, config)
    try {
      sendJson(res, 200, { ok: true, value: seam.snapshot(sessionId) })
    } catch (error) {
      sendError(res, error, log)
    }
  }

  function handleForkmap(req, res, sessionId, config) {
    seam.setConfig(sessionId, config)
    try {
      sendJson(res, 200, { ok: true, value: seam.snapshotForkmap(sessionId) })
    } catch (error) {
      sendError(res, error, log)
    }
  }

  function handleLineage(req, res, sessionId) {
    try {
      sendJson(res, 200, { ok: true, value: seam.lineage(sessionId) })
    } catch (error) {
      sendError(res, error, log)
    }
  }

  async function handleEvent(req, res, searchParams) {
    const sessionId = searchParams.get('sessionId') ?? ''
    const seq = Number(searchParams.get('seq'))
    const before = searchParams.has('before') ? Number(searchParams.get('before')) : undefined
    const after = searchParams.has('after') ? Number(searchParams.get('after')) : undefined
    try {
      const value = await seam.readEvent({ sessionId, seq, before, after })
      sendJson(res, 200, { ok: true, value })
    } catch (error) {
      sendError(res, error, log)
    }
  }

  async function handleSurface(req, res, sessionId) {
    try {
      const value = await seam.readSurface(sessionId)
      sendJson(res, 200, { ok: true, value })
    } catch (error) {
      sendError(res, error, log)
    }
  }

  async function handleGitStatus(req, res, sessionId) {
    try {
      const value = await seam.gitStatus(sessionId)
      sendJson(res, 200, { ok: true, value })
    } catch (error) {
      sendError(res, error, log)
    }
  }

  async function handleDoctor(req, res, sessionId, config) {
    seam.setConfig(sessionId, config)
    try {
      sendJson(res, 200, { ok: true, value: await seam.doctorScan(sessionId) })
    } catch (error) {
      sendError(res, error, log)
    }
  }

  async function handleSnapshot(req, res, searchParams) {
    const sessionId = searchParams.get('sessionId') ?? ''
    const versionId = searchParams.get('versionId') ?? ''
    const path = searchParams.get('path') ?? ''
    try {
      const sha = await seam.resolveSnapshot(versionId, path)
      if (!sha) {
        sendJson(res, 200, { ok: true, value: { found: false } })
        return
      }
      const bytes = await seam.readSnapshot(sha)
      sendJson(res, 200, {
        ok: true,
        value: {
          found: true,
          sha256: sha,
          sizeBytes: bytes.byteLength,
          text: new TextDecoder().decode(bytes),
        },
      })
    } catch (error) {
      sendError(res, error, log)
    }
  }

  /**
   * GET /api/plugins/dsh-simple-chat-edit/summaries?sessionId=&boundarySeq=&format=
   *
   * The boundary digest + optional LLM summary, read from the plugin's OWN
   * artifact (`<pluginDataHome()>/dsh-simple-chat-edit/summaries/<sessionId>.jsonl`).
   * The view fetches this once per open (whole session, merged by boundarySeq);
   * `?boundarySeq=` narrows to one row and `?format=md` renders a human-readable
   * export. Purely a read: no LLM call is ever made here.
   *
   * `enabled: false` (the `summary` switch is off) ⇒ the client keeps rendering
   * the plain version rows, exactly like 0.4.x.
   *
   * `tree` (outline forest, lib/boundary-tree.js): one entry per boundary with
   * `{parent, children, discardedCount}` computed from the exact `discardedSeqs`
   * sets. It is built from ALL records (not just the `?boundarySeq=` slice) so an
   * indented outline stays complete, and it is OMITTED when no record carries a
   * usable set (old artifacts, never-recorded sessions) — the client then falls
   * back to a flat list.
   */
  async function handleSummaries(req, res, searchParams, seamRef) {
    const sessionId = searchParams.get('sessionId') ?? ''
    if (sessionId === '') {
      sendJson(res, 400, { ok: false, error: { code: 'missing-session', message: 'sessionId is required' } })
      return
    }
    const boundarySeq = searchParams.has('boundarySeq') ? Number(searchParams.get('boundarySeq')) : null
    const format = searchParams.get('format') ?? 'json'
    try {
      const enabled = seamRef.configFor(sessionId)?.summary === true
      const stored = await readSummaries(seamRef.storeRoot(), sessionId)
      // Stored records win; boundaries with no stored line get their digest
      // DERIVED from the log (old sessions never wrote one — real-machine
      // finding the list showed no content at all). Host-side
      // surface replacements are filtered out of the version list and reported
      // as a count instead of being mixed into the user's own changes.
      const merged = typeof seamRef.boundariesFor === 'function'
        ? seamRef.boundariesFor(sessionId, stored.records)
        : { records: stored.records, derived: 0, hostReplacementCount: 0 }
      const records = merged.records
      const { skipped, error } = stored
      const picked = boundarySeq === null ? latestByBoundary(records) : records.filter((r) => r.boundarySeq === boundarySeq)
      if (format === 'md') {
        const body = renderSummariesMarkdown(sessionId, picked)
        res.writeHead(200, {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Content-Length': Buffer.byteLength(body),
          'Cache-Control': 'no-store',
        })
        res.end(body)
        return
      }
      // Degrade, never guess: an unavailable forest omits the field entirely
      // instead of shipping a flat-but-looks-nested structure.
      let tree = null
      try {
        const forest = boundaryTreeOf(records)
        if (forest !== null) tree = forest.tree
      } catch (treeError) {
        log(`simple-chat-edit: summaries tree unavailable: ${String(treeError?.message ?? treeError)}`)
      }
      sendJson(res, 200, {
        ok: true,
        value: {
          enabled,
          sessionId,
          skipped,
          error,
          records: picked,
          // How many records came from the log instead of the artifact store.
          derived: picked.filter((record) => record?.derived === true).length,
          // Host-side surface replacements excluded from the read-point list.
          hostReplacementCount: merged.hostReplacementCount ?? 0,
          ...(tree === null ? {} : { tree }),
        },
      })
    } catch (caught) {
      sendError(res, caught, log)
    }
  }

  /**
   * GET /api/plugins/simple-chat-edit/boundaryFull?sessionId=&seq=
   *
   * The FULL replaced text of ONE boundary — the read side of the Edit-History
   * row 「expand」. The `/summaries` digests cap every quote at 60 chars and
   * the list at 3 entries (wire budget); opening a row shows ALL of the
   * changes, so the client fetches this lazily per opened row. Purely a read
   * (versioning.boundaryFullText): no LLM call, no write.
   */
  function handleBoundaryFull(res, searchParams, seamRef) {
    const sessionId = searchParams.get("sessionId") ?? ""
    const seq = Number(searchParams.get("seq"))
    if (sessionId === "" || !Number.isSafeInteger(seq)) {
      sendJson(res, 400, { ok: false, error: { code: "bad-request", message: "sessionId and seq are required" } })
      return
    }
    if (typeof seamRef.boundaryFullText !== "function") {
      sendJson(res, 503, { ok: false, error: { code: "unavailable", message: "boundary full text unavailable" } })
      return
    }
    try {
      const out = seamRef.boundaryFullText(sessionId, seq)
      if (out?.error !== undefined && out?.error !== null) {
        sendJson(res, 404, { ok: false, error: out.error })
        return
      }
      sendJson(res, 200, { ok: true, value: out.value })
    } catch (caught) {
      sendError(res, caught, log)
    }
  }

  /**
   * Close guard V2 running-state query — the sync-read data source for the client
   * (beforeunload block): a host → client state polling channel (a page inside
   * beforeunload cannot await an async query, so the client pulls a cached snapshot
   * every GUARD_POLL_MS). Reuses close-guard detection: runningSessions(ctx) is the
   * all-session running list (agent/queued/jobs/unclosed rounds).
   * No sessionId → { running: [...] }; with one → single-session runningState.
   * The all-session shape also carries { surface, quitVeto } (carrier surface, see
   * the file header): **this endpoint is the host-side source of carrier-surface
   * evidence** — four request-level rules (capability header / request UA contains
   * Electron / request URL **or Referer** contains `dsh-desktop-`) + host desktop
   * traces; any request-level rule matching ⇒ desktop page (client does not arm the
   * native gate). Note: our own polling URL has no query ⇒ the page marker is
   * actually read from the **Referer** (see close-guard.js refererOf).
   * Pure read, no side effects (the guard only detects + confirms; it never
   * interrupts or writes events).
   */
  function handleRunningState(req, res, hostCtx, sessions, agents, searchParams) {
    try {
      // Isomorphic with the index.js harness `simpleChatEdit.runningState` (the
      // dynamic-bridge entry already has it, index.js); the HTTP side adds the fetch
      // channel for published-mode clients.
      const guardCtx = { sessions, agents, jobs: hostCtx?.jobs }
      const sessionId = searchParams.get('sessionId') ?? ''
      const value = sessionId
        ? sessionRunningState(guardCtx, sessionId)
        // Pass the url along + let the host read the Referer itself: the reporter's
        // shell put the desktop marker in a query parameter (`?…&dsh-desktop-mode=…`),
        // while **our own polling URL has no query** ⇒ the marker lives only in the
        // Referer (see close-guard.js refererOf / pageSurfaceOf).
        : { running: runningSessions(guardCtx), ...guardSurfaceOf(hostCtx, req?.headers, req?.url) }
      sendJson(res, 200, { ok: true, value })
    } catch (error) {
      sendError(res, error, log)
    }
  }

  /**
   * POST body parse + dispatch shared by the rollback/git ops.
   * `validate(args)` returns `null` or a wire `{code,message}` problem object;
   * a problem is answered with HTTP 400 **before** any side effect (setConfig /
   * dispatch), so a malformed range never reaches the executor.
   */
  function handleJsonPost(req, res, fn, { validate = null } = {}) {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      body += chunk
      if (body.length > MAX_BODY_BYTES) {
        sendJson(res, 413, {
          ok: false,
          error: { code: 'payload-too-large', message: 'payload exceeds 64 KiB' },
        })
        req.destroy()
      }
    })
    req.on('error', () => { /* socket errors are terminal; nothing to send */ })
    req.on('end', async () => {
      let args = {}
      if (body.length > 0) {
        try {
          args = JSON.parse(body)
        } catch {
          sendJson(res, 400, {
            ok: false,
            error: { code: 'bad-json', message: 'request body is not valid JSON' },
          })
          return
        }
      }
      const sessionId = String(args?.sessionId ?? '')
      if (typeof validate === 'function') {
        const problem = validate(args)
        if (problem !== null && problem !== undefined) {
          sendJson(res, 400, { ok: false, error: problem })
          return
        }
      }
      if (sessionId) seam.setConfig(sessionId, parseSimpleChatEditConfig(req.headers))
      try {
        const value = await fn(args)
        sendJson(res, 200, { ok: true, value })
      } catch (error) {
        sendError(res, error, log)
      }
    })
  }

  function handlePost(req, res, op) {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      body += chunk
      if (body.length > MAX_BODY_BYTES) {
        sendJson(res, 413, {
          ok: false,
          error: { code: 'payload-too-large', message: 'payload exceeds 64 KiB' },
        })
        req.destroy()
      }
    })
    req.on('error', () => { /* socket errors are terminal; nothing to send */ })
    req.on('end', async () => {
      let args = {}
      if (body.length > 0) {
        try {
          args = JSON.parse(body)
        } catch {
          sendJson(res, 400, {
            ok: false,
            error: { code: 'bad-json', message: 'request body is not valid JSON' },
          })
          return
        }
      }
      // fold endpoint: the range must be **raw safe integers** (Number(null)=0 /
      // Number('')=0 / Number(true)=1 once folded a missing param into seq 0,
      // shadowing the first node). A missing end = automatic boundary — a legal
      // path, behavior unchanged.
      if (op === 'fold' && !isFoldRange(args)) {
        sendJson(res, 400, {
          ok: false,
          error: { code: 'bad-request', message: 'fold 需要原始整数 start；提供 end 时须为原始整数且 end ≥ start' },
        })
        return
      }
      // A caller-supplied span is always ignored: the host recomputes from the session log (blocks forged shadow ranges).
      if (SPAN_OPS.has(op)) args = withoutClientSpan(args)
      const sessionId = String(args?.sessionId ?? '')
      if (sessionId) seam.setConfig(sessionId, parseSimpleChatEditConfig(req.headers))
      // Late binding: editor API first; the rest are taken on the spot from the **same object reference** in extraOps (see the note above).
      const opFn = api[op] ?? extraOps[op]
      if (typeof opFn !== 'function') {
        sendJson(res, 404, {
          ok: false,
          error: { code: 'unknown-op', message: `unknown operation "${op}"` },
        })
        return
      }
      // Source decision for the auto-collapse default-off gate: an HTTP fold = explicitly
      // initiated by the client user ⇒ stamp userInitiated (the writer only admits explicit
      // user folds; the automatic layer goes through foldOneChunk, not through here).
      if (op === 'fold') args = { ...args, userInitiated: true }
      // Compute the shadow from the file before edit ops (bypasses the host's sparse
      // events; the user's approach). recall mode switched to tail (shadows the target
      // round and everything after it) — same semantics as the index.js harness entry
      // (the HTTP entry previously missed the change and stayed round; the two entries
      // diverging violates "an edit must work through whichever entry it goes through").
      if ((op === 'recall' || op === 'editAndResend' || op === 'regenerate' || op === 'rewriteReply') && !args?.span) {
        try {
          const target = typeof args?.seq === 'number' ? args.seq : args?.messageId
          if (target !== undefined && target !== null && !args?.span) {
            // Edit = start over from that message ⇒ tail (the target and everything after); `roundOnly` falls back to in-round shadowing.
            const mode = op === 'recall' || op === 'editAndResend'
              ? (args?.roundOnly === true ? 'round' : 'tail')
              : 'round'
            // Aligned with the index.js harness entry — **single**
            // spanProbeFromFile (span + file-snapshot facts read back in one pass). The
            // old implementation called spanFromFile first and only fell back to
            // spanProbeFromFile when span was null = two file reads per request, and
            // the file could be flushed between the two snapshots (TOCTOU: span and
            // facts from different snapshots, the decision could contradict itself);
            // one probe is internally self-consistent, zero divergence between entries.
            const probe = await dshAdapter.spanProbeFromFile(sessionId, target, mode)
            if (probe?.span) {
              args = { ...args, span: probe.span }
              // The regenerate resend original = the **file-side** original of the
              // user message preceding that round (probe.prompt = the original of the
              // user at the round-span start), same source as the index.js harness
              // entry — host-core does not scan the in-memory sparse events directly.
              if (op === 'regenerate' && probe.prompt) args = { ...args, regeneratePrompt: probe.prompt }
            } else {
              // Passed down as **explicit status** (no more guessing from "span is null
              // + facts") — not-persisted → message-pending; already-shadowed →
              // target-shadowed; not-found → message-not-found; replay-failed →
              // internal error. spanMissArgsOf returns only when the file side has
              // genuine snapshot evidence; without evidence → the business layer
              // decides from the in-memory view.
              //
              // ⚠️ Public-layer safety: here you **cannot** hang a "line-level delete
              // marker" on the `else if (op !== 'fold') {` line — after the whole line
              // (including its closing `}` and opening `{`) is deleted, the branch body
              // gets absorbed into the enclosing if as dead code (all HTTP-entry status
              // decisions silently fail while the syntax stays legal). Folded branch
              // differences use **block-level replacement** instead (private branch /
              // public branch each complete, brackets self-consistent).
              const miss = spanMissArgsOf(probe)
              if (miss) args = { ...args, ...miss }
            }
          }
        } catch { /* span computation failed, fall back internally */ }
      }
      try {
        const result = await opFn(args)
        sendJson(res, 200, result)
      } catch (error) {
        sendError(res, error, log)
      }
    })
  }

  return (req, res) => {
    // Security boundary (file header): loopback socket peer + Host loopback; browser
    // Origin must be same-origin. Fail-closed — any mismatch is a 403 and never
    // reaches any handler / seam / session read.
    if (!isLoopbackRequest(req, { allowRemote: remoteAllowed() })) {
      return sendJson(res, 403, {
        ok: false,
        error: { code: 'origin-not-allowed', message: 'request must arrive on the loopback interface' },
      })
    }
    if (!originAllowed(req.headers?.origin, req.headers?.host)) {
      return sendJson(res, 403, {
        ok: false,
        error: { code: 'origin-not-allowed', message: 'browser origin does not match this host' },
      })
    }
    const url = new URL(req.url ?? '/', 'http://simple-chat-edit.local')
    const segments = url.pathname.split('/').filter(Boolean)
    const op = segments.at(-1) ?? ''
    const searchParams = url.searchParams
    const sessionId = searchParams.get('sessionId') ?? ''
    const config = parseSimpleChatEditConfig(req.headers)

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, x-simple-chat-edit-config, x-retrace-config',
      })
      res.end()
      return
    }
    if (req.method === 'GET') {
      switch (op) {
        case 'versions':
          return handleVersions(req, res, sessionId, config)
        case 'forkmap':
          // @deprecated the fork-map tab was removed from the client
          // UI. The route + projection stay for tests and external readers.
          return handleForkmap(req, res, sessionId, config)
        case 'lineage':
          // @deprecated no plugin-UI consumer after the fork-tab removal.
          return handleLineage(req, res, sessionId)
        case 'event':
          return void handleEvent(req, res, searchParams)
        case 'surface':
          return void handleSurface(req, res, sessionId)
        case 'status':
          return void handleGitStatus(req, res, sessionId)
        case 'doctor':
          return handleDoctor(req, res, sessionId, config)
        case 'summaries':
          return void handleSummaries(req, res, searchParams, seam)
        case 'boundaryFull':
          return void handleBoundaryFull(res, searchParams, seam)
        case 'snapshot':
          return void handleSnapshot(req, res, searchParams)
        // Close guard V2: running state (client polls the cache; pure read).
        case 'runningState':
          return void handleRunningState(req, res, ctx, sessions, agents, searchParams)
        default:
          return sendJson(res, 404, {
            ok: false,
            error: { code: 'unknown-op', message: `unknown operation "${op}"` },
          })
      }
    }
    if (req.method !== 'POST') {
      return sendJson(res, 405, {
        ok: false,
        error: { code: 'method-not-allowed', message: 'POST or GET only' },
      })
    }
    // P1 rollback/git POST ops (last segment discriminates).
    if (segments.includes('rollback') && op === 'preview') {
      if (!rollback) return sendJson(res, 503, { ok: false, error: { code: 'rollback-unavailable', message: 'rollback surface unavailable' } })
      return handleJsonPost(req, res, (args) => rollback.preview(args))
    }
    if (segments.includes('rollback') && op === 'undo') {
      if (!rollback) return sendJson(res, 503, { ok: false, error: { code: 'rollback-unavailable', message: 'rollback surface unavailable' } })
      if (typeof rollback.undo !== 'function') return sendJson(res, 503, { ok: false, error: { code: 'undo-unavailable', message: 'undo surface unavailable' } })
      return handleJsonPost(req, res, (args) => rollback.undo(args))
    }
    if (segments.includes('rollback')) {
      if (!rollback) return sendJson(res, 503, { ok: false, error: { code: 'rollback-unavailable', message: 'rollback surface unavailable' } })
      return handleJsonPost(req, res, (args) => rollback.execute(args))
    }
    if (segments.includes('git') && op === 'init') {
      return handleJsonPost(req, res, (args) => seam.gitInit(String(args?.sessionId ?? '')))
    }
    // Close guard V2: the POST shape aligns with the harness dynamic bridge
    // (simpleChatEdit.runningState) — the client's callOp channel gets the same
    // shape whether it goes over the wire or HTTP.
    if (op === 'runningState') {
      return handleJsonPost(req, res, async (args) => {
        const guardCtx = { sessions, agents, jobs: ctx?.jobs }
        const sid = String(args?.sessionId ?? '')
        return sid
          ? sessionRunningState(guardCtx, sid)
          : { running: runningSessions(guardCtx), ...guardSurfaceOf(ctx, req?.headers, req?.url) }
      })
    }
    // Client-half self-report: proves "the client half loaded + registered how many
    // session Definitions / slots, through which registration entry". **Log only**
    // (ctx.logger.info ⇒ the `[dsh-simple-chat-edit] …` line in the host log); no
    // disk writes, no session writes, no state changes. The client no longer
    // "degrades silently": even when it cannot reach the registration entry it
    // reports here with definitions=0.
    if (op === 'clientReport') {
      return handleJsonPost(req, res, (args) => {
        // ⚠️ Only a **registration report** deserves the name "client: loaded". A
        // generic report (failure/diagnostic, e.g. `badgeMap-failed: HTTP 404`) carries
        // no inject/definitions/slots/seats; previously they were printed in the same
        // line format as `inject=[] definitions=0 slots=0 seats=0`, looking like "the
        // client half registered nothing at all" — that is exactly how the misjudgment
        // happened. Print them on two separate lines.
        const isLoadReport = Array.isArray(args?.inject)
          || args?.definitions !== undefined || args?.slots !== undefined || args?.seats !== undefined
        if (!isLoadReport) {
          log(`[dsh-simple-chat-edit] client report  id=${String(args?.id ?? '')}  source=${String(args?.source ?? 'none')}`)
          return { logged: true }
        }
        const injectList = Array.isArray(args?.inject) ? args.inject.join(',') : ''
        log(
          `[dsh-simple-chat-edit] client: loaded  id=${String(args?.id ?? '')}  inject=[${injectList}]`
          + `  definitions=${Number(args?.definitions) || 0}  slots=${Number(args?.slots) || 0}`
          + `  seats=${Number(args?.seats) || 0}  uiConversationSource=${String(args?.source ?? 'none')}`,
        )
        return { logged: true }
      })
    }

    // Generic dispatch (handles every `createEditorApi` op, including 0.4.124's
    // `unhide`): `api[op]` — recall / editAndResend / regenerate / **unhide** /
    // fold… all leave through here.
    // ⚠️ Route choice (unlike rollback's **hand-written branch**, and deliberately so):
    //   · `unhide` is a first-class host-core op ⇒ generic dispatch covers it
    //     natively, **no** new hand-written branch is needed, and the "wired to only
    //     one channel" mistake is impossible (rollback's hand-written branch exists to
    //     carry the preview sub-route and the differentiated rollback-unavailable
    //     error codes — neither need applies here);
    //   · therefore `unhide` does **not** go on the HTTP_ONLY_BY_DESIGN list in
    //     test/op-channel-parity.test.js — it is reachable on both channels, harness
    //     (`simpleChatEdit.unhide`) and HTTP (`api[op]`), so the stricter rule (both
    //     present) holds.
    return handlePost(req, res, op)
  }
}
