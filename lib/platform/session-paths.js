/**
 * dsh-simple-chat-edit — lib/platform/session-paths.js
 *
 * The **single implementation** of where session files live. Previously dsh.js (two places) / watchdog.js and
 * measurement scripts each hardcoded `join(homedir(), '.dsh', 'sessions')`:
 * when the base generation changes (old home → new base), "writing it separately" inevitably forks, and the reader side
 * scans the wrong base, miscounting session identifier serial numbers and shadow scope together. Converged here into one copy; all reader sides take it from here only.
 *
 * Rules (unified wording, **verbatim same order** as the session identifier table generator's
 * resolveHome()):
 *   · sessions root candidate order = [$DSH_HOME/sessions (first only if set), each base's
 *     sessions from $DSH_SESSION_BASES (comma-separated, in given order), ~/.dsh/sessions (old home, fallback)];
 *     **active base** = the first candidate directory that actually exists (mix-scanning two session tables
 *     would miscount serial numbers, so only one is taken); when none exist: if $DSH_HOME is set it is still preferred, otherwise fall back to old home.
 *     ⚠️ A machine's own non-standard bases (neither `$DSH_HOME` nor `~/.dsh`) are **always given by configuration**
 *     (`DSH_SESSION_BASES`, see extraSessionBases/sessionBases) — no concrete local
 *     directory name appears in the source; unconfigured ⇒ such bases are absent (only the two universal bases $DSH_HOME and ~/.dsh remain).
 *     ⚠️ Behavior change: when $DSH_HOME is unset and both configured bases and ~/.dsh exist, changed from "old home first"
 *     to "configured base first" (the old behavior would read ~/.dsh's history/migration residue tables; unset $DSH_HOME is itself the non-normal state).
 *   · Both session file names are recognized: session.v3.jsonl.zstd (new base) / session.jsonl.zstd (old base);
 *     when both coexist in the same session directory, take the one with the **newer mtime** (the writer only appends to the current base's copy, old residue
 *     stays at an early time; on mtime tie, SESSION_FILE_NAMES order applies, i.e. new base first).
 *   · Session identifier table location (another kind of "fixed location", converged in the same batch as bases) = override env → canonical location
 *     (generator default output) → next to the base, taking the first existing one.
 *   · **Plugin data home** (pluginDataHome, supplementary) = the home for plugin-owned data (watchdog snapshots,
 *     versioning storage root, verify-install's profiles default location), with wording **same-source as session bases**. The official
 *     `@deepseek-ai/dsh-home-paths` `resolveDshHome()` only recognizes `$DSH_HOME → ~/.dsh`; while session bases can additionally be configured
 *     via `$DSH_SESSION_BASES` ⇒ when `$DSH_HOME` is unset and extra bases are configured, "sessions read the configured base, snapshots/storage write
 *     to ~/.dsh" (storage split). See pluginDataHome() for the rules.
 *
 * Testable/reproducible: all functions accept `{ home, dshHome }` overrides (defaulting to os.homedir() /
 * process.env.DSH_HOME); passing `dshHome: null` explicitly means "treat as DSH_HOME unset", so tests need not
 * modify the process environment.
 */
import { accessSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { envCompat } from '../env-compat.js'

/**
 * Session file name candidates (array order = priority on mtime tie: **higher generation first**).
 * Fix (measured evidence): previously **only v3 was recognized** ⇒ for one session, v3 measured as **frozen** on 09-27
 *   (surface node 1,673 / surfaceTokens 482,063, log 25 entries unchanged word for word), while v4 (being written) was invisible
 *   ⇒ threshold/candidate decisions were all based on a **stale generation**. Now v4 is added and "higher generation wins" takes priority.
 */
export const SESSION_FILE_NAMES = ['session.v4.jsonl.zstd', 'session.v3.jsonl.zstd', 'session.jsonl.zstd']
export const V4_SESSION_FILE = 'session.v4.jsonl.zstd'
export const V3_SESSION_FILE = 'session.v3.jsonl.zstd'
export const V0_SESSION_FILE = 'session.jsonl.zstd'

/** Override variable for the session identifier table location (the reader-side counterpart of the generator's `--table`). */

/**
 * Configuration variable for **extra session bases**: comma-separated base directories (absolute paths, or starting with
 * `~`/`~/`. Empty items ignored, duplicates removed, order = priority).
 *
 * Why configuration rather than a constant: a machine's own non-standard bases (neither `$DSH_HOME` nor `~/.dsh`)
 * are **deployment facts**, not product semantics — writing them into the source would ship one machine's directory names
 * to everyone, and changing machines would require code changes. After making it configurable: the two **universal** bases `$DSH_HOME` and `~/.dsh`
 * stay as before, and non-standard bases are declared by the user in the environment (e.g. `DSH_SESSION_BASES=~/sessions-v2`).
 */
export const SESSION_BASES_ENV = 'DSH_SESSION_BASES'

/** Resolve the effective home (explicit override → os.homedir()). */
function homeOf(opts) {
  return opts.home ?? homedir()
}

/** Resolve the effective DSH_HOME: `undefined` = read environment; explicit null/'' = treat as unset. */
function dshHomeOf(opts) {
  if (opts.dshHome !== undefined) return opts.dshHome || null
  return process.env.DSH_HOME || null
}

/**
 * Path normalization semantics of the official `resolveDshHome()` (verbatim equivalent): `~` / `~/` / `~\` expand against the OS home,
 * then `resolve()` makes it absolute. When $DSH_HOME is set, this module must **behave consistently with the official resolver**
 * (backward compatibility), so no "own" path guessing here — just copy the official three branches.
 */
function normalizeHome(p) {
  return expandTildeIn(p, homedir())
}

/** Same three branches as above, but home is injectable (`~` expansion in `$DSH_SESSION_BASES` uses the injected home, for testability). */
function expandTildeIn(p, home) {
  if (p === '~') return resolve(home)
  if (p.startsWith('~/') || p.startsWith('~\\')) return resolve(join(home, p.slice(2)))
  return resolve(p)
}

/**
 * `$DSH_SESSION_BASES` → extra base directories (ordered dedup; unset/blank ⇒ `[]`).
 * `opts.sessionBases` is an explicit override (`null`/`''` means "treat as unset"), so tests need not modify the process environment.
 */
export function extraSessionBases(opts = {}) {
  const raw = opts.sessionBases !== undefined ? opts.sessionBases : process.env[SESSION_BASES_ENV]
  if (!raw) return []
  const home = homeOf(opts)
  const out = []
  for (const item of String(raw).split(',')) {
    const s = item.trim()
    if (!s) continue
    out.push(expandTildeIn(s, home))
  }
  return [...new Set(out)]
}

/**
 * Session base directory candidates (ordered dedup, without the `/sessions` segment):
 * `$DSH_HOME` (first only if set) → each base from `$DSH_SESSION_BASES` (in configured order) → `~/.dsh` (fallback).
 * Reader sides of "fixed locations under a base" like projcache should also reuse this function, avoiding their own candidate tables forking.
 */
export function sessionBases(opts = {}) {
  const dshHome = dshHomeOf(opts)
  const bases = []
  if (dshHome) bases.push(dshHome)
  bases.push(...extraSessionBases(opts))
  bases.push(join(homeOf(opts), '.dsh'))
  return [...new Set(bases)]
}

/** sessions root candidates (ordered dedup): $DSH_HOME first, configured bases next, old home as fallback. */
export function sessionRoots(opts = {}) {
  return [...new Set(sessionBases(opts).map((base) => join(base, 'sessions')))]
}

/**
 * Active base root: the first existing sessions directory among the candidates.
 * When none exist, aligned with the generator's resolveHome(): if $DSH_HOME is set it is still preferred (the generator would refuse
 * to run because sessions/ is missing; the reader side stays tolerant and doesn't silently switch bases); if unset, fall back to old home.
 */
export function activeSessionsRoot(opts = {}) {
  const roots = sessionRoots(opts)
  for (const r of roots) {
    try { accessSync(r); return r } catch { /* try next candidate */ }
  }
  return dshHomeOf(opts) ? roots[0] : join(homeOf(opts), '.dsh', 'sessions')
}

/**
 * **Plugin data home** = the home for plugin-owned data (snapshots / storage root / profiles location),
 * with wording **same-source as session bases** (not the "official home directory").
 *
 * Why take the "same-source" wording instead of the official `resolveDshHome()`: the official one only recognizes
 * `$DSH_HOME → ~/.dsh`, while session bases can additionally be configured via `$DSH_SESSION_BASES`. If plugin data
 * followed the official wording, when `$DSH_HOME` is unset and extra bases are configured, it would be "sessions read the configured base,
 * snapshots/storage write to `~/.dsh`" — data self-consistent (read and write use the same resolver) but **storage split**; rollback/GC/audit would
 * not see the copy where the sessions live.
 *
 * Rules (ordered, first hit returns first):
 *   ① `$DSH_HOME` set (non-blank) → **use it verbatim**: `normalizeHome()` is exactly the same as the official
 *      `resolveDshHome()` env branch (`~`/`~/` expansion + `resolve()` absolutization;
 *      blank treated as unset, same as official). ⇒ When the env is set, behavior is **verbatim identical** to before.
 *   ② Unset → take the parent directory of the **active session base** (rule = `<base>/sessions` exists, same
 *      candidate order and same existence rule as `activeSessionsRoot()`) ⇒ as long as any sessions/
 *      directory exists, `pluginDataHome() === dirname(activeSessionsRoot())` (**same-source invariant**, pinned by tests).
 *   ③ No sessions/ at all (brand-new base, session reader side hasn't landed yet either) → still take "existing
 *      base directory" by the same candidate order (configured bases → `~/.dsh`), letting plugin data follow the configured base; none exist → fall back
 *      to `~/.dsh` (consistent with `activeSessionsRoot()`'s fallback).
 *
 * Known boundary (recorded as-is, not this function's responsibility): the session side's `dshHomeOf()` treats a blank `DSH_HOME` as
 * **set** (`'   '` is still truthy); this function treats blank as unset per the official contract. Blank env is a degenerate state.
 */
export function pluginDataHome(opts = {}) {
  const dshHome = dshHomeOf(opts)
  if (dshHome && dshHome.trim().length > 0) return normalizeHome(dshHome)
  // ② Active session base (same candidate order + same existence rule: <base>/sessions)
  for (const root of sessionRoots({ ...opts, dshHome: null })) {
    try { accessSync(root); return dirname(root) } catch { /* try next candidate */ }
  }
  // ③ No sessions/ yet: by base-directory existence in the same candidate order (configured bases → old home)
  const home = homeOf(opts)
  for (const base of [...extraSessionBases(opts), join(home, '.dsh')]) {
    try { accessSync(base); return base } catch { /* try next candidate */ }
  }
  return join(home, '.dsh')
}

/** Pick the session file in a single session directory: all three generation names recognized (newer mtime wins; tie → higher generation wins); returns null if none hit. */
export function pickSessionFile(sessionDir) {
  let best = null
  let bestM = -Infinity
  for (const name of SESSION_FILE_NAMES) {
    const p = join(sessionDir, name)
    try {
      const m = statSync(p).mtimeMs
      if (m > bestM) { bestM = m; best = p }
    } catch { /* that name doesn't exist, try next */ }
  }
  return best
}

/**
 * Find the DSH session file path: probe both file names workspace by workspace under the candidate roots.
 * Candidates are ordered ⇒ when $DSH_HOME is set, only look under $DSH_HOME; when unset, look in the new base first,
 * and if the new base doesn't have the session, fall back to old home (a single session isn't mix-scanned; cross-base same-name sessions go by first hit).
 * @returns {string|null} file path (null when not found)
 */
export function sessionFilePath(sessionId, opts = {}) {
  for (const root of sessionRoots(opts)) {
    let workspaces
    try { workspaces = readdirSync(root) } catch { continue }
    for (const workspace of workspaces) {
      const hit = pickSessionFile(join(root, workspace, String(sessionId)))
      if (hit) return hit
    }
  }
  return null
}

/**
 * Find session files in the candidate roots by **id / id prefix / directory name** (`<want>` or `session-<want>`).
 * The prefix search evidence scripts need (e.g. a session identifier prefix) and "multiple hits take the first" both stay in the single implementation;
 * scripts no longer each assemble `join(root, ws, dir, 'session.jsonl.zstd')`.
 * @returns {Array<{root:string, workspace:string, dir:string, file:string}>} ordered hits
 */
export function matchSessionFiles(want, opts = {}) {
  const out = []
  const key = String(want)
  for (const root of sessionRoots(opts)) {
    let workspaces
    try { workspaces = readdirSync(root) } catch { continue }
    for (const workspace of workspaces) {
      let dirs
      try { dirs = readdirSync(join(root, workspace)) } catch { continue }
      for (const dir of dirs) {
        if (dir !== key && !dir.startsWith(key) && !dir.startsWith(`session-${key}`)) continue
        const file = pickSessionFile(join(root, workspace, dir))
        if (file) out.push({ root, workspace, dir, file })
      }
    }
  }
  return out
}

/**
 * Enumerate all session files under one sessions root (common reader-side skeleton: shared by session identifier derivation / evidence scripts).
 * Each session directory yields only one entry (when both file names coexist, take the newer mtime).
 * @returns {Array<{workspace:string, id:string, file:string}>}
 */
export function listSessionFiles(root = activeSessionsRoot()) {
  const out = []
  let workspaces
  try { workspaces = readdirSync(root) } catch { return out }
  for (const workspace of workspaces) {
    const wsDir = join(root, workspace)
    let ids
    try { ids = readdirSync(wsDir) } catch { continue }
    for (const id of ids) {
      const file = pickSessionFile(join(wsDir, id))
      if (file) out.push({ workspace, id, file })
    }
  }
  return out
}

/**
 * Workspace directory name → 2-letter abbreviation (the workspace segment of the session identifier, **single implementation**).
 *
 * The session directory name is the **workspace absolute path** with `/` replaced by `-` and `--` added at both ends
 * (`/Users/<user>/proj` → `--Users-<user>-proj--`). Abbreviation wording: first strip the
 * **machine-dependent prefix** (the user home), then strip the platform prefix (Users, home, Volumes, etc.),
 * finally take the first letters of the remaining first two segments; when there's only one segment, take its first two characters.
 *
 * ⚠️ **No** concrete username may be hardcoded here — the old implementation hardcoded one machine's username,
 * and switching machines would miscompute the workspace abbreviation (and hence the session identifier). home is derived from
 * `os.homedir()`, so this function is self-consistent on any machine.
 *
 * Merged into this module: the session identifier side's implementation also needs it
 * (assigning new numbers to sessions not in the table), and the session identifier's workspace segment must use the **same wording**
 * as the existing table to avoid errors; two implementations would fork when switching machines ⇒ converged into one (`lib/adapter/dsh.js` changed to import).
 */
export function workspaceAbbr(workspace) {
  const raw = String(workspace ?? '')
  const encoded = raw.replace(/^--/, '').replace(/--$/, '')
  let rest = encoded
  const homeEnc = homedir().replace(/\//g, '-').replace(/^-+/, '').replace(/-+$/, '')
  if (homeEnc && (rest === homeEnc || rest.startsWith(homeEnc + '-'))) {
    rest = rest.slice(homeEnc.length).replace(/^-+/, '')
  } else {
    rest = rest.replace(/^-*(?:Users|home|Volumes|private|var|tmp)-/i, '')
  }
  const parts = rest.split('-').filter(Boolean)
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toLowerCase()
  return (parts[0] ?? encoded).slice(0, 2).toLowerCase()
}

/** Override variable for the identity mapping (session id migration table) location. */
export const IDENTITY_MAP_ENV = 'DSH_SIMPLE_CHAT_EDIT_IDMAP'

/**
 * Identity mapping candidates (ordered dedup): override env → canonical location under the plugin data home.
 *
 * ⚠️ Same as the session identifier table: **no** private directory name may appear here — the mapping table is **data** (user-supplied),
 * not code. The location is specified by `$DSH_SIMPLE_CHAT_EDIT_IDMAP` (old name `$DSH_RETRACE_IDMAP` still recognized; or `opts.override`).
 */
export function identityMapCandidates(opts = {}) {
  const override = opts.override !== undefined ? opts.override : envCompat(IDENTITY_MAP_ENV, 'DSH_RETRACE_IDMAP')
  const cands = []
  if (override) cands.push(override)
  cands.push(join(pluginDataHome(opts), 'dsh-simple-chat-edit', 'idmap.identity.json'))
  return [...new Set(cands)]
}

/**
 * Take the first existing identity mapping location (none exist → return the preferred one; the caller's read failure is treated as "no mapping",
 * behavior identical to "this data doesn't exist"). **Read-only**.
 */
export function resolveIdentityMapPath(opts = {}) {
  const cands = identityMapCandidates(opts)
  for (const c of cands) {
    try { accessSync(c); return c } catch { /* try next candidate */ }
  }
  return cands[0]
}
