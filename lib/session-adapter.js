/**
 * dsh-simple-chat-edit — lib/session-adapter.js
 *
 * DSH session adapter — translates the DSH event log into input for the business layer (message-list.js).
 *
 * Responsibilities (adapter pattern):
 * - the log layer (DSH session.jsonl) objectively records every event;
 * - this adapter handles the **translation**: session events → `messages` (all messages) + `shadows` (shadowed intervals);
 * - the business layer (message-list.js) only consumes the translation result and imports nothing from DSH.
 *
 * Translation rules:
 * - messages: walk the session event view, extract user/message and assistant/message
 *   (with text content) as `{ seq, role, turn, text, source }` (chronological);
 *   **the source is passed through as well** — the business layer's turn-boundary predicate judges by `source.kind`
 *   (turn boundaries only accept kind==='user'); without the pass-through it can only fall back to `role==='user'`,
 *   and the carrier's kind:'model' would be mistaken for real user input and pollute turn boundaries (measured: the host does not block this error);
 * - shadow carriers: both forms are recognized — the new form (segment 2 of the two-segment structure: `user/message` + replace +
 *   our marker id; single source of truth for recognition in lib/marker-carrier.js) and the old form
 *   (`assistant/message` + `data.editor`, still present in historical logs); both yield their shadowed seq set;
 * - output: `projectSession(session)` → `{ messages, shadows, projection }`,
 *   projection being the result of message-list.projectMessageList.
 *
 * Purpose: business-side verification for guards/rendering/health checks — no longer relying on `session.surface.nodes`
 * (DSH 2.0.3 windowing, which tripped the share guard three times).
 */
import { projectMessageList, activeMessages, activeTurnCount } from './message-list.js'
import { isCarrierMarkerEvent, isLegacyMarkerEvent, carrierShadowedSeqs } from './marker-carrier.js'
import { sessionEvents } from './host-compat.js'

/** Extract all messages from a DSH session (business shape). Shadow carriers (two-segment structure / legacy marker) are skipped. */
export function extractMessages(session) {
  if (!session) return []
  const events = sessionEvents(session)
  const out = []
  for (const event of events) {
    if (!event || typeof event.seq !== 'number') continue
    if (event.type === 'user/message') {
      // Segment 2 of the shadow carrier (two-segment structure) = user/message but source.kind:'model' ⇒ not a message
      if (isCarrierMarkerEvent(event)) continue
      const text = extractText(event.data?.content)
      out.push({ seq: event.seq, role: 'user', turn: event.data?.turn, text, source: event.data?.source })
    } else if (event.type === 'assistant/message') {
      // Legacy retrace marker (assistant/message + data.editor) → not a message, skip
      if (isLegacyMarkerEvent(event)) continue
      const text = extractText(event.data?.message?.content)
      out.push({ seq: event.seq, role: 'assistant', turn: event.data?.turn, text, source: event.data?.message?.source })
    }
  }
  return out
}

/** Extract text-block content. */
export function extractText(content) {
  if (!Array.isArray(content)) return ''
  return content
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('')
}

/**
 * Extract shadow intervals from a DSH session (the carrier's exact shadowed seq set, chronological).
 * Both carrier forms are recognized (new = segment 2 of the two-segment structure; old = assistant/message + data.editor);
 * the value convention = carrierShadowedSeqs in lib/marker-carrier.js (the contiguous run minus the audit seq).
 */
export function extractShadows(session) {
  if (!session) return []
  const events = sessionEvents(session)
  const bySeq = new Map()
  for (const event of events) {
    if (event && typeof event.seq === 'number') bySeq.set(event.seq, event)
  }
  const shadows = []
  for (const event of events) {
    if (!event) continue
    if (!isCarrierMarkerEvent(event) && !isLegacyMarkerEvent(event)) continue
    const seqs = carrierShadowedSeqs(event, (seq) => bySeq.get(seq))
    if (seqs.length === 0) continue
    // Exact seq set (sourceEventSeqs verbatim, no min/max interval —
    // an interval would wrongly hit unshadowed messages in between (the official foldSurface only shadows surface nodes))
    shadows.push({ seqs, markerSeq: event.seq })
  }
  return shadows
}

/**
 * Project a DSH session: translation + projection in one step.
 * @returns {{ messages:Array, shadows:Array, projection:Array, active:Array, turnCount:number }}
 */
export function projectSession(session) {
  const messages = extractMessages(session)
  const shadows = extractShadows(session)
  const projection = projectMessageList(messages, shadows)
  return {
    messages,
    shadows,
    projection,
    active: activeMessages(messages, shadows),
    turnCount: activeTurnCount(messages, shadows),
  }
}
