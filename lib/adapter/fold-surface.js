/**
 * dsh-simple-chat-edit — lib/adapter/fold-surface.js
 *
 * Host-generation-aware resolution of `foldSurface`: the official entry moved from
 * `@deepseek-ai/dsh-session` to `@deepseek-ai/dsh-session-store` (patched) in newer
 * host generations. Resolution order: ① old entry; ② old entry unavailable / no export
 * ⇒ new-package entry; ③ both unavailable ⇒ throw explicitly (visible, never a silent
 * degradation). The resolution is cached (resolved once per process). The resolver is
 * injectable so positive/negative unit tests can drive it.
 */
let cached = null

const defaultTryOld = () => import('@deepseek-ai/dsh-session').then((m) => m?.foldSurface)
const defaultTryNew = () => import('@deepseek-ai/dsh-session-store').then((m) => m?.foldSurface ?? m?.default?.foldSurface)

/**
 * @param {{tryOld?:Function, tryNew?:Function, reset?:boolean}} [opts]
 * @returns {Promise<Function>} the foldSurface implementation
 * @throws neither generation supplied it ⇒ Error (message names both entry points)
 */
export async function resolveFoldSurface({ tryOld = defaultTryOld, tryNew = defaultTryNew, reset = false } = {}) {
  if (reset) cached = null
  if (cached !== null) return cached
  let oldError = null
  try {
    const fn = await tryOld()
    if (typeof fn === 'function') { cached = fn; return fn }
    oldError = new Error('old-entry: foldSurface is not a function')
  } catch (error) { oldError = error }
  try {
    const fn = await tryNew()
    if (typeof fn === 'function') { cached = fn; return fn }
    throw new Error('new-entry: foldSurface is not a function')
  } catch (newError) {
    throw new Error(`foldSurface unavailable: neither @deepseek-ai/dsh-session nor @deepseek-ai/dsh-session-store supplied it (old: ${String(oldError?.message ?? oldError)}; new: ${String(newError?.message ?? newError)})`)
  }
}

/** Test-only: clear the cache. */
export function __resetFoldSurfaceCache() { cached = null }
