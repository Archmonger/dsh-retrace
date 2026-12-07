/**
 * dsh-simple-chat-edit — lib/assistant-edit-store.js
 *
 * The plugin-owned artifact store for **assistant-message edits**.
 *
 * Why an artifact instead of a session event: DSH can replace a *user* message
 * (the marker carrier is a `user/message` with `surfaceOp:{op:'replace'}`), but
 * an `assistant/message` can never be replaced in place — the core forbids
 * `sourceEventSeqs` on assistant messages, and a replace must list every
 * shadowed node. Every log-only event type (`feedback/record`, …) has a closed
 * schema, so there is no safe container for structured blocks either. The edit
 * therefore lives here, in the plugin's own data directory:
 *
 *   <storeRoot()>/assistant-edits/<sessionId>.jsonl
 *
 * One JSON object per line, append-only, last record per `seq` wins:
 *   { seq, messageId, blocks: [...], removedCalls: [callId], at }
 * `blocks` carries the blocks to render (text/reasoning rewritten, image/other
 * kept) and `removedCalls` the tool-call ids whose rows the edited view hides —
 * tool calls are never rewritten, the assistant message keeps them. A record
 * with `blocks: null` means "restore the original reply" (the client drops its
 * local override). The artifact is durable and independently readable
 * (`cat`/`jq`), and it never reaches the model context: the ordered surface is
 * untouched, so the conversation the model sees is unchanged.
 *
 * Crash safety mirrors lib/summary-store.js: a torn last line is skipped, a
 * missing/corrupt file reads as "no edits", and writes resolve to `{ok:false}`
 * instead of throwing (a full disk must never break an op).
 */
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export { MAX_BLOCK_CHARS, MAX_EDIT_BLOCKS, MAX_REMOVED_CALLS, normalizeEditedBlocks, normalizeRemovedCalls } from './assistant-edit-blocks.js'

/** Directory (under the plugin data home root) holding one file per session. */
export const ASSISTANT_EDIT_DIR = 'assistant-edits'

/** Path-safe session id (host-controlled, but never trusted as a path). */
function safeId(sessionId) {
  return String(sessionId ?? 'unknown').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 200)
}

/** The per-session assistant-edit artifact path. */
export function assistantEditFilePath(root, sessionId) {
  return join(root, ASSISTANT_EDIT_DIR, `${safeId(sessionId)}.jsonl`)
}

/**
 * Append one edit record. Fire-and-forget safe: resolves to `{ok:false, error}`
 * on any filesystem failure instead of throwing.
 * @param {string} root - plugin data home root
 * @param {string} sessionId
 * @param {{seq:number, messageId?:string, blocks:Array<object>|null, removedCalls?:string[], at:number}} record
 * @returns {Promise<{ok:boolean, path:string, error?:string}>}
 */
export async function appendAssistantEdit(root, sessionId, record) {
  const path = assistantEditFilePath(root, sessionId)
  try {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    // A LEADING newline keeps this record on its own line even when the previous
    // write was torn (no trailing newline): the torn line stays isolated and is
    // skipped by the reader instead of swallowing the next good record.
    await appendFile(path, `\n${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 })
    return { ok: true, path }
  } catch (error) {
    return { ok: false, path, error: String(error?.message ?? error) }
  }
}

/**
 * Read every record of one session (never throws).
 * @param {string} root
 * @param {string} sessionId
 * @returns {Promise<Array<object>>}
 */
export async function readAssistantEditRecords(root, sessionId) {
  const path = assistantEditFilePath(root, sessionId)
  try {
    const raw = await readFile(path, { encoding: 'utf8' })
    const out = []
    for (const line of raw.split('\n')) {
      const trimmed = line.trim()
      if (trimmed.length === 0) continue
      try {
        const record = JSON.parse(trimmed)
        if (record && Number.isSafeInteger(record.seq) && record.seq >= 0) out.push(record)
      } catch {
        // torn/garbage line — skip, keep reading the rest
      }
    }
    return out
  } catch {
    return []
  }
}

/**
 * The effective edit map of one session: `seq -> {blocks, removedCalls, at}`
 * with the last record per seq winning and `blocks === null` records removed
 * (restored).
 * @param {string} root
 * @param {string} sessionId
 * @returns {Promise<Map<number, {blocks:Array<object>, removedCalls:string[], at:number}>>}
 */
export async function readAssistantEdits(root, sessionId) {
  const records = await readAssistantEditRecords(root, sessionId)
  const map = new Map()
  for (const record of records) {
    if (record.blocks === null) map.delete(record.seq)
    else if (Array.isArray(record.blocks)) {
      const removedCalls = Array.isArray(record.removedCalls)
        ? record.removedCalls.filter((id) => typeof id === 'string' && id.length > 0)
        : []
      map.set(record.seq, { blocks: record.blocks, removedCalls, at: record.at ?? null })
    }
  }
  return map
}

/** Wire shape of one edit (the client renders `blocks`, hides `removedCalls`). */
export function assistantEditWireOf(seq, edit) {
  return { seq, blocks: edit.blocks, removedCalls: edit.removedCalls ?? [], at: edit.at ?? null }
}
