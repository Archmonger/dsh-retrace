/**
 * dsh-simple-chat-edit — lib/boot-pin.js
 *
 * Retry scheduling for the boot batch pin (**sole responsibility:** when to run again).
 *
 * Why this moved out of lib/index.js (external issue #1: desktop tray-exit deadlock):
 * the original implementation was an inline recursive `setTimeout` whose handle was
 * dropped — never `unref`ed, never cleared in dispose. The host is on the Node side —
 * one 30s recursion (up to 20 attempts ≈ 10 minutes after boot) pinned the host event
 * loop, and the exit/shutdown flow had to wait for it to finish (one of the two drags
 * on desktop exit; see lib/watchdog.js for the other).
 *
 * Same shape as lib/watchdog.js: timer creation/destruction is injectable
 * (`schedule` / `unschedule`), so "was the handle unrefed" and "does dispose cancel
 * it" are caught directly by tests instead of review. Responsibility boundary: this
 * module only decides "when to retry"; "what a retry does" is injected via `run()`
 * (the wiring point passes a title-cleanup round), and "are there sessions to process
 * right now" is injected via `hasResidentSessions()`. This module has zero imports
 * and zero host-service references (unit-testable, and it can enter the
 * dynamic-package realm too).
 */

/** Default retry cap (aligned with the 0.4.19 boot window: 20 × 30s ≈ 10 minutes after boot). */
export const BOOT_PIN_MAX_ATTEMPTS = 20
/** Default retry interval. */
export const BOOT_PIN_DELAY_MS = 30_000

/**
 * Build the boot retry chain.
 * @param {object} options
 * @param {() => Promise<any>} options.run The actual work (`value.total` in the return value is used for logging).
 * @param {() => boolean} options.hasResidentSessions Whether there are sessions to process right now.
 * @param {(line: string) => void} [options.log] Diagnostic log.
 * @param {number} [options.maxAttempts] Retry cap (including the first run).
 * @param {number} [options.delayMs] Retry interval.
 * @param {(cb: () => void, ms: number) => unknown} [options.schedule] Timer creation
 *   (defaults to global setTimeout; `unref` is called on the returned handle if present).
 * @param {(handle: unknown) => void} [options.unschedule] Timer destruction (defaults to global clearTimeout).
 * @returns {{ dispose(): void }} dispose = stop the retry chain + cancel any pending timer (idempotent).
 */
export function createBootPinRetry({
  run,
  hasResidentSessions,
  log = () => {},
  maxAttempts = BOOT_PIN_MAX_ATTEMPTS,
  delayMs = BOOT_PIN_DELAY_MS,
  schedule = (cb, ms) => setTimeout(cb, ms),
  unschedule = (handle) => clearTimeout(handle),
} = {}) {
  if (typeof run !== 'function') throw new TypeError('createBootPinRetry: run must be a function')
  if (typeof hasResidentSessions !== 'function') throw new TypeError('createBootPinRetry: hasResidentSessions must be a function')

  let timer = null
  let disposed = false

  /** Arm the next attempt (index = next). At the cap nothing is armed and the chain ends naturally. */
  function arm(next) {
    if (disposed || next >= maxAttempts) return
    timer = schedule(() => {
      timer = null
      step(next + 1)
    }, delayMs)
    // The host is on the Node side: without unref ⇒ this 30s recursion pins the event loop
    // for 10 minutes after boot, dragging exit/shutdown along. With unref the host exits
    // when it should (while sessions remain, other handles keep the event loop alive anyway).
    if (timer && typeof timer.unref === 'function') timer.unref()
  }

  function step(current) {
    if (disposed) return
    const finish = () => arm(current)
    if (!hasResidentSessions()) {
      finish()
      return
    }
    Promise.resolve()
      .then(() => run())
      .then((result) => {
        log(`simple-chat-edit: bootPin(${current}) → ${result?.value?.total ?? 0} 个驻留会话标题已处理`)
      })
      .catch((error) => {
        log(`simple-chat-edit: bootPin error: ${String(error).slice(0, 160)}`)
      })
      .then(finish)
  }

  step(0)

  return {
    /** Stop the retry chain and cancel any pending timer (safe to call repeatedly). */
    dispose() {
      disposed = true
      if (timer !== null) {
        unschedule(timer)
        timer = null
      }
    },
  }
}
