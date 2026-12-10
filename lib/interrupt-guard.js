/**
 * dsh-simple-chat-edit · lib/interrupt-guard.js
 *
 * R4 interrupt-round governance.
 *
 * Goal: before exiting/closing a session, prompt the user about sessions with
 * an "unclosed turn" so they don't assume the task ended cleanly.
 *
 * Design (per implementation plan §R4, iron rule "verify the official turn-closing path first"):
 *   - The official `dsh-agent-loop/lib/index.js` guarantees in a finally block
 *     that `turn/end` is always written (including interruptions with
 *     reason.kind='error') — normal exit/interrupt paths never leave an
 *     unclosed turn;
 *   - Unclosed turns only appear in "crash / force-kill / power-loss" scenarios:
 *     there is a turn/start but no turn/end (interrupted/aborted are official
 *     normal closures, not in this category);
 *   - Therefore this guard **only detects + prompts, and never auto-writes
 *     turn/end** (racing with official persistence would introduce double
 *     writes; and a plugin should not backfill persistent events at runtime —
 *     the same class of constraint as the iron rule "do not delete/renumber
 *     persistent events inside the plugin").
 *
 * Detection function:
 *   unclosedTurns(session) → { turn, state: 'open' }[]
 *     Scans the session event view: turn/start opens, turn/end closes; still
 *     open at the tail = unclosed.
 */
import { sessionEvents, sessionIds } from './host-compat.js'

/**
 * Scan a session for unclosed rounds.
 * @param {object} session - DSH session object (event view provided by the host-compat accessor).
 * @returns {Array<{turn: number, state: 'open'}>}
 *
 * ⚠️ Criterion: report only **truly unclosed** rounds — those with
 * a turn/start and no corresponding turn/end at the tail (crash/force-kill scene).
 * A turn/end with reason.kind 'interrupted'/'aborted' is an official **normal closure**
 * (user-initiated interruption; the agent-loop finally block guarantees the write). Measured on the archive:
 * of 69 sessions, 666 aborted + 126 interrupted were all normal closures, and only 10 were truly open —
 * treating those as "unclosed" would print a misleading warning on 91% of sessions at every exit.
 */
export function unclosedTurns(session) {
  const events = sessionEvents(session)
  const found = []
  let openTurn = null
  for (const event of events) {
    if (!event || typeof event !== 'object') continue
    if (event.type === 'turn/start') {
      openTurn = event.data?.turn
    } else if (event.type === 'turn/end') {
      openTurn = null
    }
  }
  // Still an unclosed turn at the tail (crash/force-kill scene)
  if (openTurn !== null) {
    found.push({ turn: openTurn, state: 'open' })
  }
  return found
}

/**
 * Attach the pre-exit prompt: when the plugin disposes, log one warning
 * (non-blocking) for each "currently attached and has unclosed rounds" session.
 * The caller (the ctx.effect cleanup in apply) is responsible for triggering
 * it on exit/reload.
 *
 * No client-side popups (non-blocking prompts are presented by the host UI inside
 * the session — this plugin only handles detection and logging; rendering an
 * unclosed-round prompt in the client timeline belongs to the UI layer and can be
 * extended later).
 * @param {object} ctx - cordis ctx.
 * @param {(line: string) => void} log - log function.
 * @param {() => Array<object>} [sessionList] - active session list (defaults to ctx.sessions).
 */
export function attachExitWarning(ctx, log, sessionList) {
  return () => {
    const sessions = typeof sessionList === 'function' ? sessionList() : ctx?.sessions
    if (!sessions || typeof sessions !== 'object') return
    const ids = sessionIds(sessions)
    for (const id of ids) {
      const session = typeof sessions.get === 'function' ? sessions.get(id) : sessions[id]
      if (!session) continue
      const unclosed = unclosedTurns(session)
      if (unclosed.length === 0) continue
      const summary = unclosed.map((u) => `turn ${u.turn} (${u.state})`).join(', ')
      log(`simple-chat-edit-interrupt-guard: 会话 ${id} 存在未闭合轮次 ${summary}——中断未干净收尾，重启后可能触发旧光标回放；建议退出前先体检（dsh-log-contract check）`)
    }
  }
}

/**
 * Run the detection on a given session (for direct CLI/test calls).
 * @param {object} session - session object or { events: [...] }.
 * @returns {Array<{turn: number, state: string}>}
 */
export function detectUnclosed(session) {
  return unclosedTurns(session)
}
