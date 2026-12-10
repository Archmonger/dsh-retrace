/**
 * dsh-simple-chat-edit — GitAdapter ().
 *
 * All git activity rides the host subprocess seam (`ctx.subprocess`):
 * read-only commands (`rev-parse`, `status`, `ls-tree`) run freely; write
 * commands (`init`, `update-ref`, `checkout`, the one-time initial commit)
 * are only ever issued from user-confirmed flows (one-click init, artifact
 * rollback). Nothing here touches the working tree directly — every file
 * change goes through `ctx.fs` (workspace sandbox) or `git checkout` with a
 * strict path allow-list.
 *
 * The adapter is transport-shaped for tests: the caller injects `run` (one
 * spawn spec in → one outcome out) and `writeText` (workspace sandbox write),
 * so the test suite exercises the full decision logic with a fake runner
 * instead of a real git binary.
 */

import { isAbsolute, join, relative, resolve } from 'node:path'

/** Minimal `.gitignore` written by the one-click init (never touches user files). */
/** Append the missing entries to the end of an existing .gitignore (never overwrites user content). */
export function mergeGitignore(existing) {
  if (typeof existing !== 'string' || existing.trim() === '') return MINIMAL_GITIGNORE
  const have = new Set(existing.split('\n').map((l) => l.trim()).filter(Boolean))
  const missing = MINIMAL_GITIGNORE.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && !have.has(l))
  if (!missing.length) return existing
  const sep = existing.endsWith('\n') ? '' : '\n'
  return existing + sep + '# added by dsh-simple-chat-edit (one-click git init)\n' + missing.join('\n') + '\n'
}

export const MINIMAL_GITIGNORE = [
  '# created by dsh-simple-chat-edit (one-click git init) — remove freely',
  'node_modules/',
  'dist/',
  '*.log',
  '',
].join('\n')

const SPILL_LIMIT = 256 * 1024

/** git binary "not there" (ENOENT) ⇒ treat as not-a-repo, instead of bubbling the host exception up as 500/internal. */
function isGitMissing(error) {
  if (error && typeof error === 'object' && error.code === 'ENOENT') return true
  return /ENOENT|cannot find .*git|executable.*not found/i.test(String(error?.message ?? error))
}

/** "File does not exist"-class errors ⇒ safe to create; any other read failure counts as "state unknown" (writes forbidden). */
function isMissingFile(error) {
  if (error && typeof error === 'object' && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return true
  return /ENOENT|ENOTDIR|no such file|not found|does not exist|不存在/i.test(String(error?.message ?? error))
}

/** Run-spec → outcome shim over the real host subprocess seam. */
export function createSubprocessRunner(ctx, log = () => {}) {
  const command = async (argv, cwd, signal) => {
    try {
      const git = await ctx.subprocess.resolveExecutable('git')
      const handle = ctx.subprocess.spawn({
        argv: [git, ...argv],
        cwd,
        stdio: {
          stdin: 'ignore',
          stdout: { maxBytes: 256 * 1024, spill: { maxBytes: SPILL_LIMIT } },
          stderr: { maxBytes: 256 * 1024, spill: { maxBytes: SPILL_LIMIT } },
        },
        graceMs: 30_000,
        signal,
        env: {},
      })
      const outcome = await handle.done
      const collected = handle.collected
      const read = (reader) => {
        const value = reader.readFrom(0)
        return value.text ?? ''
      }
      return {
        ok: outcome.exitCode === 0,
        exitCode: outcome.exitCode,
        stdout: read(collected.stdout),
        stderr: read(collected.stderr),
      }
    } catch (error) {
      // Guardrail ③: git missing (ENOENT from resolveExecutable/spawn) ⇒ report "command failed";
      // the upper layer treats it as "not a repo" (status ⇒ null / init ⇒ clean failure), never bubbling up.
      if (!isGitMissing(error)) throw error
      log(`simple-chat-edit: git executable unavailable: ${String(error?.message ?? error)}`)
      return { ok: false, exitCode: 127, stdout: '', stderr: `git executable unavailable: ${String(error?.message ?? error)}` }
    }
  }
  const writeText = async (target, content, sandboxPolicy) => {
    try {
      await ctx.fs.writeText(target, content, undefined, undefined, sandboxPolicy)
    } catch (error) {
      // Compatibility: some host implementations require Uint8Array (historical bug: string ⇒ "reading 'trim'")
      if (!(error && /trim|readonly|Uint8/i.test(String(error)))) throw error
      await ctx.fs.writeText(target, new TextEncoder().encode(content), undefined, undefined, sandboxPolicy)
    }
  }
  // Optional read interface (**tri-state**, 0.4.135 feature ② guardrail ② production wiring): used for
  // "append rather than overwrite" when the host exposes readText/read. Return-value semantics:
  //   string    = existing content was read;
  //   null      = explicitly "file does not exist" (read reports an ENOENT-class error) ⇒ safe to create;
  //   undefined = **state unknown** (host has no read interface / read failure of unknown cause) ⇒ upper layer forbids writing .gitignore
  //               (better not to create it than to overwrite a user's existing file — without these three states,
  //               "no read interface" and "read null" collapse to the same value ⇒ always write MINIMAL, which is
  //               exactly the overwrite defect being fixed).
  const readText = async (target) => {
    const fn = ctx.fs?.readText ?? ctx.fs?.read
    if (typeof fn !== 'function') return undefined
    try {
      const value = await fn.call(ctx.fs, target)
      if (typeof value === 'string') return value
      if (value && typeof value.text === 'string') return value.text
      if (value instanceof Uint8Array) return new TextDecoder().decode(value)
      return undefined
    } catch (error) {
      return isMissingFile(error) ? null : undefined
    }
  }
  return { command, writeText, readText }
}

/**
 * Create the git adapter.
 * @param {object} deps
 * @param {(argv: string[], cwd: string, signal?: AbortSignal) => Promise<{ok:boolean, exitCode?:number, stdout:string, stderr:string}>} deps.command
 * @param {(target: string, content: string, sandboxPolicy: any) => Promise<void>} deps.writeText — workspace sandbox write (one-click init's .gitignore).
 * @param {(line: string) => void} [deps.log]
 */
export function createGitAdapter({ command, writeText, readText = null, log = () => {} }) {
  /** Write text; if the host reports a string-type problem (historical bug: "reading 'trim'") ⇒ retry once with Uint8Array. */
  async function writeTextResilient(target, content, policy) {
    try { return await writeText(target, content, policy) }
    catch (error) {
      if (!/trim|readonly|Uint8/i.test(String(error))) throw error
      return await writeText(target, new TextEncoder().encode(content), policy)
    }
  }
  /** Detect the enclosing repository root from `cwd` (outer repos included). */
  async function detect(cwd, signal) {
    if (typeof cwd !== 'string' || cwd.length === 0) return null
    const run = await command(['rev-parse', '--show-toplevel'], cwd, signal)
    if (!run.ok) return null
    const root = run.stdout.trim()
    return root.length > 0 ? root : null
  }

  /**
   * Read-only repo status at `cwd`: HEAD hash + dirty flag + porcelain paths.
   * Returns null when `cwd` is not inside a repository.
   */
  async function status(cwd, signal) {
    if (typeof cwd !== 'string' || cwd.length === 0) return null
    const run = await command(['rev-parse', '--show-toplevel'], cwd, signal)
    if (!run.ok) return null
    const root = run.stdout.trim()
    if (root.length === 0) return null
    const head = await command(['rev-parse', 'HEAD'], cwd, signal)
    if (!head.ok) return { root, headHash: null, dirty: false, paths: [] }
    const headHash = head.stdout.trim()
    const dirtyRun = await command(['status', '--porcelain'], cwd, signal)
    const paths = dirtyRun.ok
      ? dirtyRun.stdout.split('\n').map((line) => line.replace(/^.../, '')).filter((p) => p.length > 0)
      : []
    return { root, headHash, dirty: paths.length > 0, paths }
  }

  /** Files present at `headHash` among `paths` (rollback allow-list pre-filter). */
  async function presentAt(cwd, headHash, paths, signal) {
    if (paths.length === 0) return []
    const run = await command(['ls-tree', '-r', '--name-only', headHash, '--', ...paths], cwd, signal)
    if (!run.ok) return []
    const present = new Set(run.stdout.split('\n').filter((p) => p.length > 0))
    return paths.filter((p) => present.has(p))
  }

  /** Guard every path: relative, inside cwd, no `..` escape, not absolute. */
  function guardPaths(cwd, paths) {
    const base = resolve(cwd)
    const safe = []
    for (const path of paths) {
      if (typeof path !== 'string' || path.length === 0) continue
      if (isAbsolute(path)) continue
      const resolved = resolve(base, path)
      const rel = relative(base, resolved)
      if (rel.startsWith('..') || isAbsolute(rel)) continue
      safe.push(rel)
    }
    return safe
  }

  /**
   * Roll `paths` back to their content at `headHash` (`git checkout <hash> -- <paths>`).
   * Only paths present at the commit are touched; absent ones are no-ops.
   * @returns {{ok: boolean, checked: string[], skipped: string[], stderr?: string}}
   */
  async function checkout(cwd, headHash, paths, signal) {
    const safe = guardPaths(cwd, paths)
    if (safe.length === 0) return { ok: true, checked: [], skipped: [] }
    const present = await presentAt(cwd, headHash, safe, signal)
    const skipped = safe.filter((p) => !present.includes(p))
    if (present.length === 0) return { ok: true, checked: [], skipped }
    const run = await command(['checkout', headHash, '--', ...present], cwd, signal)
    if (!run.ok) {
      log(`simple-chat-edit: git checkout failed: ${run.stderr.trim()}`)
      return { ok: false, checked: [], skipped: safe, stderr: run.stderr }
    }
    return { ok: true, checked: present, skipped }
  }

  /**
   * One-click init for a non-repository workspace: `git init` + minimal
   * `.gitignore` + a baseline commit + the `refs/dsh/versions` ref (the
   * plugin's own ref; the default branch is only touched by the baseline
   * commit). Deleting `refs/dsh/versions` afterwards restores the pre-plugin
   * git state (the baseline commit and .gitignore remain).
   *
   * Three guardrails (0.4.135 feature ②):
   *  ① detect first — already inside a repo (outer repos count too) ⇒ **do not run init**, return an explicit status
   *    `{ok:false, alreadyRepo:true, reason:'already-repository', root}`;
   *  ② readText absent ⇒ an existing .gitignore is invisible ⇒ **do not write a single byte** (better not
   *    to create it than to overwrite a user file); only `git add .gitignore` after writing it;
   *  ③ git missing (ENOENT) ⇒ clean failure as "not a repo" (`ok:false`), no throw.
   * @returns {{ok: boolean, root: string, headHash?: string, alreadyRepo?: boolean, reason?: string, stderr?: string}}
   */
  async function init(cwd, signal) {
    const base = resolve(cwd)
    // Guardrail ①: first ask "are we already inside a repo" (outer repos count too) — already in a repo ⇒ never init.
    const inRepo = await detect(base, signal)
    if (inRepo) return { ok: false, root: inRepo, alreadyRepo: true, reason: 'already-repository' }
    const initRun = await command(['init', '-q'], base, signal)
    if (!initRun.ok) return { ok: false, root: base, stderr: initRun.stderr }
    // Guardrail ②: only dare to touch .gitignore when the **current state is known** (content read /
    // explicit "file does not exist"); state unknown (host has no read interface, read failure of unknown
    // cause ⇒ readText returns undefined) ⇒ do not write a single byte and do not add it either (better
    // not to create it than to overwrite a user's existing file).
    if (typeof readText === 'function') {
      const gitignoreTarget = join(base, '.gitignore')
      let existing
      try {
        existing = await readText(gitignoreTarget)
      } catch {
        existing = undefined // read threw ⇒ state unknown ⇒ writes forbidden
      }
      if (existing !== undefined) {
        const desired = mergeGitignore(existing)
        if (desired !== existing) {
          try {
            await writeTextResilient(gitignoreTarget, desired, undefined)
          } catch (error) {
            return { ok: false, root: base, stderr: `write .gitignore failed: ${String(error)}` }
          }
          const add = await command(['add', '.gitignore'], base, signal)
          if (!add.ok) return { ok: false, root: base, stderr: add.stderr }
        }
      }
    }
    const identityArgs = ['-c', 'user.name=dsh-simple-chat-edit', '-c', 'user.email=simple-chat-edit@localhost']
    let commit = await command([...identityArgs, 'commit', '-q', '--allow-empty', '-m', 'chore(dsh-simple-chat-edit): initialize version tracking'], base, signal)
    if (!commit.ok) {
      // Fallback: some environments do not support -c prefix args ⇒ retry once in the plainest form
      commit = await command(['commit', '-q', '--allow-empty', '-m', 'chore(dsh-simple-chat-edit): initialize version tracking'], base, signal)
    }
    if (!commit.ok) return { ok: false, root: base, stderr: commit.stderr }
    const head = await command(['rev-parse', 'HEAD'], base, signal)
    const headHash = head.ok ? head.stdout.trim() : undefined
    if (headHash) {
      await command(['update-ref', 'refs/dsh/versions', headHash], base, signal)
    }
    return { ok: true, root: base, headHash }
  }

  return { detect, status, checkout, init }
}
