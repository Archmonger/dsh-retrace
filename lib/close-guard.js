/**
 * dsh-simple-chat-edit · lib/close-guard.js
 *
 * Close guard — prevents accidental closing: closing a session with **running tasks** interrupts and loses progress.
 *
 * Background: a user just accidentally closed a conversation with running tasks and lost progress. Small task.
 *
 * Seam research conclusions:
 * - Detection side is feasible: agent.status('idle'|'running' official lifecycle), agent.inbox (queued work,
 *   can exist even at status=idle), unclosedTurns (crash/force-kill scenes; interrupt-guard already has it),
 *   ctx.jobs.list() (background tasks);
 * - Officially there is no seam on the blocking side: neither host nor client has a "before session close" plugin hook (host UI internal operation);
 *   the available exit moment = plugin dispose (the last plugin hook on app exit/reload; same pattern as
 *   interrupt-guard's attachExitWarning);
 * - So we deliver the alternative path (allowed): ① full **running detection** (including jobs/queued, more complete than only checking unclosed
 *   rounds) ② a **strong prompt** on dispose (in Chinese, listing running sessions and reasons) ③ a host handler for the client to
 *   query single-session/all-session running state (a real dialog can hook in once a host UI seam appears).
 *
 * Iron rule: detect + prompt only; never interrupt/cancel an agent, never write events (interrupting is an explicit user action;
 * the guard only confirms on the user's "close" action — when this plugin has no such seam it only prompts, never acts for the user).
 *
 * ── Host surface determination (external issue #1: desktop tray-exit deadlock) ─────────────
 *
 * Scene: on DSH Desktop, clicking the tray "Quit" did nothing and the App wouldn't quit (only force quit worked); turning off this plugin's
 * "quit confirmation" fixed it immediately; the web version was always fine. Facts verified one by one:
 *  ① The client's `onBeforeUnload` calls `preventDefault()` for every `kind !== 'unknown'`
 *     — even empty sessions are intercepted;
 *  ② DSH Desktop's Electron shell **does not** handle `will-prevent-unload`
 *     (basis for desktop host behavior: the 2.0.9 desktop host doesn't handle it). Electron's default semantics = respect the page's
 *     veto and pop no UI at all ⇒ **once a page veto is raised**, it is silent: no dialog,
 *     no visible feedback to the user;
 *  ③ The exit entry **varies by Desktop version/platform** (this is the root cause of this issue: don't treat one entry
 *     as the whole truth):
 *     · The external report (DSH Desktop 0.9.0 / Windows) kind of entry **does** trigger the page's
 *       `beforeunload` ⇒ ② takes effect: the veto is silently swallowed and the user sees "clicked quit, nothing happened,
 *       only force quit works";
 *     · On the 2.0.9 shell verified on this machine, the tray item goes through `requestQuit(0)` → `createDesktopShutdown`
 *       → `generation.release()` → `window.destroy()` → `app.exit(code)`
 *       (and `before-quit` is also folded into the same path by `preventDefault() + requestQuit(0)`)
 *       ⇒ `destroy()` / `app.exit()` **never** pass through the page's `beforeunload`; on that kind of version
 *       quitting already works fine (unrelated to this plugin);
 *  ④ Conversely, an ordinary browser (web version) pops a native confirmation box for `beforeunload`, so the page veto is
 *     **visible** to the user ⇒ arming the native gate is an effective action only on this path.
 *
 * ⇒ The page cannot tell which class the host belongs to, and on ③'s first class the veto is silent (it would stall quitting with zero feedback)
 * — so **desktop never arms** the native gate (regardless of version): on 2.0.9-like versions it is a no-op anyway,
 * and on 0.9.0-like versions it can deadlock quitting. "Whether this page's host carries quit-veto (the veto is visible to the user)"
 * is an attribute only the **host side** knows; the host decides it and ships it with the existing runningState payload (reusing the existing
 * channel, nothing new). The client arms the native gate only when the host explicitly answers true (see
 * lib/close-guard-client.js quitVetoOf).
 *
 * The rules take **request-level evidence**. The capability header (the first rule) was the **first fix** for that externally reported issue:
 * the DSH Desktop main process attaches a generation capability header to **every** HTTP/WS request to the renderer
 * (`electron-runtime`'s installRendererAccessHeader;
 * `webRequest.onBeforeSendHeaders({urls:['<all_urls>']})`, and it strips any same-named header from the request first
 * ⇒ page JS cannot forge it). Header present ⇒ this request comes from Desktop's Electron page.
 *
 * ⚠️ **Second round (external issue #1 still deadlocked on retest)**: that fix only holds for **shells that attach the capability
 * header**. The reporter's machine (Dsh Desktop 0.9.0 / Windows) runs the harness on **pure Node**
 * (`node.exe … resources\app\harness-node-entry.mjs`) + an Electron render page, and all three old rules
 * measured false one by one (capability header 0 hits; the three service names
 * `desktopBrowserAccess`/`desktopRuntime`/`desktopPnpmBootstrap` 0 hits; `process.versions.electron` falsy).
 * The old implementation classified "**no evidence at all**" as `BROWSER` (`pageSurfaceOf` ends with a direct
 * return BROWSER) ⇒ `quitVeto=true` ⇒ the client **armed the native gate as before** ⇒ still couldn't quit, and more
 * insidiously than on 0.9.0 (it intercepted even when idle). The raw response the reporter captured was decisive:
 * `{"running":[],"surface":"browser","quitVeto":true}`.
 *
 * ⇒ The rules became **four request-level evidence rules + one host trace**; any request-level evidence hit means desktop page:
 *   ① capability header `x-dsh-desktop-renderer` non-empty (shells that attach the header);
 *   ② the request `user-agent` contains `Electron` (**a page property itself**; a pure Node host can also read it);
 *   ③ the request URL or **`Referer`** contains `dsh-desktop-` (the reporter's shell query-parameter prefix
 *      `?token=…&dsh-desktop-mode=advanced&dsh-desktop-platform=…`).
 *      ⚠️ Recheck: **our own** polling hits `ROUTE_BASE+'/runningState'`
 *      (**no query**) and the wire channel passes `undefined` ⇒ **the URL rule never fires for production requests**;
 *      same-origin fetch defaults to `strict-origin-when-cross-origin`, which puts the **full page URL** in `Referer`
 *      ⇒ **Referer is the channel where the host side can really see the page mark** (keep both: the URL rule still works for external direct calls);
 *   ④ host traces (the process is Electron / desktop-only services registered) → neutral state `unknown`.
 *   None of the three **and** no desktop host trace ⇒ then judge `BROWSER` (a real browser page still arms;
 *   "flipping the default" would also turn off the web-side protection, so what was added is a **positive rule**, not a flipped default).
 *
 * The client has its own **veto** (lib/close-guard-client.js `shouldArmNativeGate`): the page's
 * own `navigator.userAgent` contains Electron or the page URL contains `dsh-desktop-` ⇒ never
 * arm. The semantics: the host saying "you may arm" only means "no objection"; **arm only when both are true** — two independent rules
 * back each other up (a shell can rewrite the Electron segment in the UA; then the host-side capability header/URL rules apply).
 *
 * Known neutral states (the default takes the **not-armed** side): the dynamic-bridge wire channel cannot get the request object; the host can tell
 * it is Electron but the request carries no request-level evidence at all (old desktop shell / an ordinary browser page in desktop-compat mode).
 * Both are judged unknown (or a browser page vetoed by the client) ⇒ the client does not arm the native gate, degrading to
 * "running banner only".
 *
 * Probe (`installSurfaceProbe`): writes each decision's **inputs and result** into the host log, deduplicated by combination,
 * so the reporter can locate which rule took effect in one run (no more guessing at each other).
 */
// unclosedTurns reuses interrupt-guard directly (that file has zero imports, no cycle);
// no inline copy — future interrupt-guard evolution (e.g. reason awareness) syncs automatically.
import { unclosedTurns } from './interrupt-guard.js'
// Session enumeration compatibility: new host SessionStore.list() / old host keys(); never use Object.keys(service)
// (that would fetch the service's own fields instead of session ids ⇒ the running scan silently comes up empty; see the host-compat comment).
import { sessionIds } from './host-compat.js'

/** Decide whether a single session is "running" (any unfinished work counts; for pre-close confirmation).
 * Aligned with the official shape — the agent.inbox public surface is
 *  hasPending/nextStep/nextTurn (no queued/pending); jobs snapshots link by owner.id
 *  (no sessionId/session field). */
export function runningState(sessionId, { agent, session, jobs = [] } = {}) {
  const reasons = []
  // 1) agent activity (status official lifecycle: running = a driver is running;
  //    idle in the maintenance phase is also mapped to idle officially — see the queued reason for coverage)
  if (agent && typeof agent.status === 'string' && agent.status === 'running') {
    reasons.push('agent-running')
  }
  // 2) queued/pending work — official Inbox: hasPending = nextTurn/nextStep either non-empty
  //    (an idle agent can still have queued messages/pending work — exactly the scenario the guard must prevent)
  const inbox = agent?.inbox
  let queued = 0
  if (inbox && typeof inbox === 'object') {
    if (typeof inbox.hasPending === 'boolean' && inbox.hasPending) {
      // exact count: nextTurn/nextStep array lengths; when the array is unavailable, hasPending=true is recorded as 1+
      const nt = Array.isArray(inbox.nextTurn) ? inbox.nextTurn.length : 0
      const ns = Array.isArray(inbox.nextStep) ? inbox.nextStep.length : 0
      queued = nt + ns > 0 ? nt + ns : 1
    }
  }
  if (queued > 0) reasons.push(`queued-${queued}`)
  // 3) unclosed turns (crash/force-kill scenes; interrupted/aborted are official normal closures and don't count — reusing interrupt-guard)
  const unclosed = unclosedTurns(session)
  if (unclosed.length > 0) reasons.push(`unclosed-turn-${unclosed.map((u) => u.turn).join(',')}`)
  // 4) background jobs — official jobs snapshots link by owner.id (owner = the session's agent)
  if (Array.isArray(jobs)) {
    const mine = jobs.filter((j) => {
      if (!j) return false
      const owner = j.owner
      const ownerId = typeof owner === 'string' ? owner : owner?.id
      return ownerId === sessionId
    })
    if (mine.length > 0) reasons.push(`jobs-${mine.length}`)
  }
  return { sessionId, running: reasons.length > 0, reasons }
}

/**
 * Read the jobs snapshot. Official list(caller) semantics = return only ownerless jobs or jobs belonging to that caller;
 * list() without a caller gives only ownerless jobs. Here: ① if service.list accepts a caller parameter →
 *   fetch per session with the {id} caller; ② if it doesn't accept parameters → degrade to full list + filter by owner.id.
 * @returns {Array} official job snapshot array (or empty).
 */
function readJobs(ctx, sessionId) {
  try {
    const service = ctx?.jobs
    if (!service || typeof service.list !== 'function') return []
    // Official LocalJobRegistry.list(caller): caller shape { id } (used for owner matching)
    const list = sessionId !== undefined
      ? service.list({ id: sessionId })
      : service.list()
    return Array.isArray(list) ? list : []
  } catch { return [] }
}

/**
 * Scan all sessions and return the running list (for the dispose strong prompt and client queries).
 * @param {object} ctx - cordis ctx (sessions/agents/jobs).
 * @returns {Array<{sessionId:string, reasons:string[]}>} running sessions (idle sessions don't appear in the result).
 */
export function runningSessions(ctx) {
  const sessions = ctx?.sessions
  if (!sessions || typeof sessions !== 'object') return []
  const ids = sessionIds(sessions)
  const out = []
  for (const id of ids) {
    const session = typeof sessions.get === 'function' ? sessions.get(id) : sessions[id]
    const agent = (() => {
      try {
        const registry = ctx?.agents
        if (!registry) return null
        return typeof registry.get === 'function' ? registry.get(id) : registry[id]
      } catch { return null }
    })()
    // Fetch jobs per session (official list(caller={id}) returns only that session's jobs; unreadable degrades to empty)
    const jobs = readJobs(ctx, String(id))
    const state = runningState(String(id), { agent, session, jobs })
    if (state.running) out.push({ sessionId: state.sessionId, reasons: state.reasons })
  }
  return out
}

/** Single-session state (client query). Idle returns { running:false }. */
export function sessionRunningState(ctx, sessionId) {
  const sessions = ctx?.sessions
  const session = sessions && typeof sessions.get === 'function' ? sessions.get(String(sessionId)) : undefined
  const agent = (() => {
    try {
      const registry = ctx?.agents
      if (!registry) return null
      return typeof registry.get === 'function' ? registry.get(String(sessionId)) : registry[String(sessionId)]
    } catch { return null }
  })()
  const jobs = readJobs(ctx, String(sessionId))
  return runningState(String(sessionId), { agent, session, jobs })
}

// ── Host surface: decide "whether this page's host carries quit-veto" ─────────────────────────────
/** The generation capability header the DSH Desktop main process attaches to every renderer request (page JS cannot forge it). */
export const DESKTOP_RENDERER_HEADER = 'x-dsh-desktop-renderer'

/** Desktop shell mark in the request URL (the parameter prefix of the shell from the external report; see file header ③). */
export const DESKTOP_URL_MARK = 'dsh-desktop-'

/** The Electron segment in the request `user-agent` (Electron render pages carry it by default; the shell can change it ⇒ used as one of three rules). */
export const DESKTOP_UA_RE = /electron/i

/** Host surface values. Semantics in the file header comment. */
export const PAGE_SURFACE = Object.freeze({
  /** DSH Desktop's Electron page: the native `beforeunload` gate is silent here. */
  DESKTOP_RENDERER: 'desktop-renderer',
  /** Ordinary browser page: the native `beforeunload` confirmation box appears here. */
  BROWSER: 'browser',
  /** Neutral state: no request evidence available / Electron is visible but the request carries no capability header. */
  UNKNOWN: 'unknown',
})

/**
 * Service names the DSH Desktop host side injects (desktop-only). Any one present ⇒ this host is a desktop shell.
 * Used only for the "should we fall back to the neutral state" decision, not for the "is this an Electron page" decision.
 */
const DESKTOP_HOST_SERVICES = ['desktopBrowserAccess', 'desktopRuntime', 'desktopPnpmBootstrap']

/** Safely fetch an optional service (unregistered / value-lookup throwing is treated as "absent"). */
function serviceOf(ctx, name) {
  try {
    return typeof ctx?.get === 'function' ? ctx.get(name) : undefined
  } catch { return undefined }
}

/** Whether this host shows Electron/desktop-shell traces (several independent rules; any hit is true). */
export function desktopHostEvidence(ctx) {
  try {
    if (typeof process !== 'undefined' && process?.versions?.electron) return true
  } catch { /* no process on the browser side */ }
  for (const name of DESKTOP_HOST_SERVICES) {
    if (serviceOf(ctx, name)) return true
  }
  return false
}

/**
 * Case-insensitively read a request header, normalizing the value to a string (missing/empty always returns '').
 * Node's `req.headers` names are already lowercase, but shapes going through serialization/proxies may not be ⇒ compare key by key.
 */
function headerText(headers, name) {
  if (!headers || typeof headers !== 'object') return ''
  try {
    for (const [key, value] of Object.entries(headers)) {
      if (String(key).toLowerCase() !== name) continue
      if (typeof value === 'string') return value
      if (Array.isArray(value)) return value.filter((v) => typeof v === 'string').join(' ')
      return value === undefined || value === null ? '' : String(value)
    }
  } catch { return '' }
  return ''
}

/** Whether the request headers carry the Desktop renderer capability header (value content doesn't matter: non-empty is the evidence). */
function hasDesktopRendererHeader(headers) {
  return headerText(headers, DESKTOP_RENDERER_HEADER).length > 0
}

/** Whether the request `user-agent` contains Electron (a page property itself; a pure Node host can also read it). */
export function isElectronRequest(headers) {
  return DESKTOP_UA_RE.test(headerText(headers, 'user-agent'))
}

/** Whether a URL/string carries the desktop shell mark (`dsh-desktop-`). */
export function hasDesktopUrlMark(url) {
  return typeof url === 'string' && url.includes(DESKTOP_URL_MARK)
}

/**
 * **The channel where the page mark is actually visible on the host side = `Referer`**:
 * our client polling hits `ROUTE_BASE + '/runningState'` (**no query**), and the wire channel passes
 * `undefined` ⇒ the third rule (request **URL** contains the mark) is always false for **production requests**; "the function passes" does not mean
 * "reachable in production". Meanwhile same-origin `fetch` defaults to `strict-origin-when-cross-origin`, which puts the
 * **full page URL** (including `?…&dsh-desktop-mode=…`) in `Referer` ⇒ that is where the host side can really read the page mark.
 * Keep both: the URL rule still works for external/direct calls, and the Referer rule covers our own polling.
 */
export function refererOf(headers) {
  return headerText(headers, 'referer') || headerText(headers, 'referrer')
}

/**
 * **Input snapshot** for the decision (the probe writes it into the log, so it is shaped separately and unit-testable).
 * @returns {{header:boolean, electronUa:boolean, urlMark:boolean, desktopHost:boolean, ua:string}}
 */
export function surfaceEvidenceOf(headers, { desktopHost = false, url = '' } = {}) {
  const ua = headerText(headers, 'user-agent')
  return {
    header: hasDesktopRendererHeader(headers),
    electronUa: DESKTOP_UA_RE.test(ua),
    urlMark: hasDesktopUrlMark(url),
    refererMark: hasDesktopUrlMark(refererOf(headers)),
    desktopHost: desktopHost === true,
    // Keep only the first 160 characters: the UA can be very long, and the log shouldn't be flooded by it; enough to see whether there's an Electron segment.
    ua: ua.length > 160 ? `${ua.slice(0, 160)}…` : ua,
  }
}

/**
 * Decide the host surface from **request evidence + host traces** (pure function, unit-testable).
 * Order is priority: any request-level evidence holding ⇒ desktop page (not armed); only when none hold do we look at host traces.
 * @param {object} [headers] Node `req.headers` shape; undefined when the request object is unavailable.
 * @param {object} [opts] `{ desktopHost, url }`; url = the request's URL (path+query).
 * @returns {'desktop-renderer'|'browser'|'unknown'}
 */
export function pageSurfaceOf(headers, { desktopHost = false, url = '' } = {}) {
  if (hasDesktopRendererHeader(headers)) return PAGE_SURFACE.DESKTOP_RENDERER
  if (isElectronRequest(headers)) return PAGE_SURFACE.DESKTOP_RENDERER
  if (hasDesktopUrlMark(url)) return PAGE_SURFACE.DESKTOP_RENDERER
  // The production channel for the page mark (see the refererOf comment): our own polling URL has no query, so the mark is only in the Referer.
  if (hasDesktopUrlMark(refererOf(headers))) return PAGE_SURFACE.DESKTOP_RENDERER
  // No request-level evidence at all. Host is visible as Electron ⇒ neutral state (could be an old desktop shell that didn't attach the header, or an
  // ordinary browser page in desktop-version compatibility mode; the two are indistinguishable) ⇒ leave it to the caller to handle on the safe side.
  if (desktopHost) return PAGE_SURFACE.UNKNOWN
  return PAGE_SURFACE.BROWSER
}

/**
 * Whether this host surface can carry quit-veto (the page's veto is visible to the user).
 * browser → true; desktop-renderer → false; unknown → null (unknown ⇒ client doesn't arm).
 */
export function quitVetoFor(surface) {
  if (surface === PAGE_SURFACE.BROWSER) return true
  if (surface === PAGE_SURFACE.DESKTOP_RENDERER) return false
  return null
}

/**
 * Decision + input snapshot (authoritative entry point; both `guardSurfaceOf` and the probe use it).
 * @returns {{surface:string, quitVeto:boolean|null, evidence:object}}
 */
export function surfaceDecisionOf(ctx, headers, url) {
  const desktopHost = desktopHostEvidence(ctx)
  const evidence = surfaceEvidenceOf(headers, { desktopHost, url })
  const surface = pageSurfaceOf(headers, { desktopHost, url })
  return { surface, quitVeto: quitVetoFor(surface), evidence }
}

// ── Host surface probe ────────────────────
let surfaceProbeLog = null
const surfaceProbeSeen = new Map()

/**
 * Install the host-surface probe. **Deduplicates by "input combination"**: the same combination is printed only the first time (the client polls every 5s;
 * without deduplication the log would be flooded).
 *
 * The combination space is **bounded**: the decision only looks at four booleans (capability header / UA-Electron / URL mark / host desktop
 * trace) ⇒ at most 16 combinations, so "not flooding the log" is structural (bounded combination space), no extra count cap needed
 * (that kind of code would have dead code / risk of being written wrong).
 * @param {(line:string)=>void} log host log function (the `ctx.logger.info` layer).
 */
export function installSurfaceProbe(log) {
  surfaceProbeLog = typeof log === 'function' ? log : null
  surfaceProbeSeen.clear()
  if (surfaceProbeLog) {
    surfaceProbeLog(
      'simple-chat-edit-close-guard: 承载面探针已启用(按入参组合去重,组合最多 16 种)。规则 = ①能力头 ' +
      `${DESKTOP_RENDERER_HEADER} ②请求 UA 含 Electron ③请求 URL **或 Referer** 含 ${DESKTOP_URL_MARK}` +
      '(页面标记在宿主侧真正可见的通道是 Referer —— 我们自己的轮询 URL 无 query) ④宿主桌面痕迹(→unknown)。' +
      '任一请求级规则成立 ⇒ surface=desktop-renderer / quitVeto=false(客户端不武装原生门)。',
    )
  }
}

/** Uninstall the probe (for dispose/tests). */
export function uninstallSurfaceProbe() {
  surfaceProbeLog = null
  surfaceProbeSeen.clear()
}

/** Probe state (for tests: proving "same combination only once"). */
export function surfaceProbeState() {
  return { installed: surfaceProbeLog !== null, combos: surfaceProbeSeen.size }
}

/** Write one decision into the host log, deduplicated by combination. */
function reportSurfaceDecision({ surface, quitVeto, evidence }) {
  if (!surfaceProbeLog) return
  const key = [
    surface, quitVeto === null ? 'null' : String(quitVeto),
    evidence.header ? 'H' : '-', evidence.electronUa ? 'U' : '-',
    evidence.urlMark ? 'R' : '-', evidence.refererMark ? 'F' : '-', evidence.desktopHost ? 'D' : '-',
  ].join('|')
  const times = surfaceProbeSeen.get(key) ?? 0
  surfaceProbeSeen.set(key, times + 1)
  if (times > 0) return
  const yn = (value) => (value ? '有' : '无')
  surfaceProbeLog(
    `simple-chat-edit-close-guard: 承载面判定 surface=${surface} quitVeto=${quitVeto === null ? 'null' : quitVeto} ｜ 入参 ` +
    `能力头=${yn(evidence.header)} 请求UA-Electron=${yn(evidence.electronUa)} URL标记=${yn(evidence.urlMark)} ` +
    `Referer标记=${yn(evidence.refererMark)} 宿主桌面痕迹=${yn(evidence.desktopHost)} ｜ UA="${evidence.ua}"`,
  )
}

/**
 * Host-surface description for the runningState payload (the **only** decision entry on the host side).
 * @param {object} ctx - cordis ctx (used to inspect host traces).
 * @param {object} [headers] - the `req.headers` of the request; wire/harness channels pass undefined.
 * @param {string} [url] - the URL of the request (path+query); wire/harness channels pass undefined.
 * @returns {{ surface:string, quitVeto:boolean|null }}
 */
export function guardSurfaceOf(ctx, headers, url) {
  const decision = surfaceDecisionOf(ctx, headers, url)
  reportSurfaceDecision(decision)
  // The client-drawn confirmation gate's event receipt piggybacks on this same request (no action when there's no closeGuardEvent parameter).
  reportClientGateEvent(url)
  return { surface: decision.surface, quitVeto: decision.quitVeto }
}

/**
 * Mount the "pre-close strong prompt": on plugin dispose (app exit/reload), if there are running sessions → a Chinese prompt
 * listing each session and its reasons (agent-running/queued/jobs/unclosed-turn). Only prompts, never interrupts.
 * @returns cleanup function (the caller runs it in dispose).
 */
export function attachCloseGuard(ctx, log = () => {}) {
  // Log sink for the client-drawn confirmation gate (see reportClientGateEvent below): installed at assembly time, revoked at dispose.
  installClientGateLog(log)
  return () => {
    uninstallClientGateLog()
    let running
    try {
      running = runningSessions(ctx)
    } catch (error) {
      log(`simple-chat-edit-close-guard: 扫描失败 ${String(error).slice(0, 120)}`)
      return
    }
    if (running.length === 0) return
    const lines = running.map((r) => `  - 会话 ${r.sessionId}(${r.reasons.join(', ')})`)
    log(`simple-chat-edit-close-guard: ⚠️ 有 ${running.length} 个会话存在运行中任务/未完成对话,关闭将中断进度:\n${lines.join('\n')}`)
    log('simple-chat-edit-close-guard: 若需保留进度,请先等任务完成或确认中断;中断后未闭合轮可体检(dsh-log-contract check)')
  }
}

// ── Event receipts for the client-drawn confirmation gate ─────────────────────
//
// The page side (close-guard-client.js) reports one event on block/allow/failure. **Channel** = the existing
// `GET /api/plugins/simple-chat-edit/runningState?closeGuardEvent=…` (the host side's only existing
// client→host HTTP surface; adding a separate route would fight the priority of existing prefix routes, so no new channel is created).
// No silent failures: block/allow/failure must all be greppable in the host log; **deduplicate per site** (once per
// event+surface+running-count); the client's 5s polling is unaffected (no parameter = no action).
export const CLIENT_GATE_EVENT_PARAM = 'closeGuardEvent'

let clientGateLog = null
const clientGateSeen = new Set()

/** Install the event-log sink (called at assembly time; repeat calls = reset the dedup table). */
export function installClientGateLog(log) {
  clientGateLog = typeof log === 'function' ? log : null
  clientGateSeen.clear()
  return clientGateLog !== null
}

/** Uninstall the event-log sink (for dispose/tests). */
export function uninstallClientGateLog() {
  clientGateLog = null
  clientGateSeen.clear()
}

/** Event-receipt state (for tests: proving "same combination logged only once"). */
export function clientGateEventState() {
  return { installed: clientGateLog !== null, seen: clientGateSeen.size }
}

/**
 * Parse the client confirmation-gate event from one runningState request's URL and log it, **deduplicated by combination**.
 * @param {string} [url] the request's path+query; no action when there's no parameter or no sink.
 * @returns {string|null} the recorded combination key (first time only), otherwise null.
 */
export function reportClientGateEvent(url) {
  if (clientGateLog === null || typeof url !== 'string' || !url.includes(CLIENT_GATE_EVENT_PARAM)) return null
  let params
  try {
    params = new URL(url, 'http://simple-chat-edit.local').searchParams
  } catch { return null }
  const event = params.get(CLIENT_GATE_EVENT_PARAM)
  if (!event) return null
  const surface = params.get('surface') ?? ''
  const running = params.get('running') ?? ''
  const key = `${event}|${surface}|${running}`
  if (clientGateSeen.has(key)) return null
  clientGateSeen.add(key)
  clientGateLog(`simple-chat-edit-close-guard: 客户端确认门事件 event=${event} surface=${surface || '-'} running=${running || '-'}(同类仅记一次)`)
  return key
}
