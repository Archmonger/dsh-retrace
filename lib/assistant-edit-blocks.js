/**
 * dsh-simple-chat-edit — lib/assistant-edit-blocks.js
 *
 * Pure validation for edited assistant replies (no Node/platform imports, so
 * both the host-core business layer and the artifact store can use it).
 *
 * A reply edit is a **display** edit: the session log and the model context are
 * never touched, so nothing here can make the transcript structurally wrong.
 * Two things travel on the wire:
 *
 *   blocks        the ordered blocks to render in place of the reply — prose
 *                 (`text`/`reasoning`, rewritable), images (kept as-is) and
 *                 unknown `other` blocks (kept as-is).
 *   removedCalls  tool-call ids whose rows disappear from the edited view.
 *                 Tool calls are never rewritten: the assistant message keeps
 *                 them, only their rendered rows are hidden.
 */

/** Maximum number of blocks one edited reply may carry. */
export const MAX_EDIT_BLOCKS = 400

/** Maximum characters of one edited prose block. */
export const MAX_BLOCK_CHARS = 200000

/** Maximum number of tool-call rows one edited reply may hide. */
export const MAX_REMOVED_CALLS = 400

/** Maximum characters of one tool-call id. */
export const MAX_CALL_ID_CHARS = 200

/** Maximum serialised size of a kept structural block (image / other). */
export const MAX_STRUCTURE_CHARS = 20000

/** Block kinds an edited reply may carry. */
const KINDS = new Set(['text', 'reasoning', 'image', 'other'])

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function serialisedLength(value) {
  try {
    const text = JSON.stringify(value)
    return typeof text === 'string' ? text.length : Infinity
  } catch {
    return Infinity
  }
}

/**
 * Normalise an edited block list coming off the wire.
 * @param {unknown} blocks
 * @returns {{ok:true, blocks:Array<object>}|{ok:false, error:string}}
 */
export function normalizeEditedBlocks(blocks) {
  if (!Array.isArray(blocks)) return { ok: false, error: 'blocks must be an array' }
  if (blocks.length > MAX_EDIT_BLOCKS) return { ok: false, error: `too many blocks (max ${MAX_EDIT_BLOCKS})` }
  const out = []
  for (const block of blocks) {
    if (!isPlainObject(block)) return { ok: false, error: 'each block must be an object' }
    const kind = block.kind
    if (!KINDS.has(kind)) return { ok: false, error: `unsupported block kind: ${String(kind)}` }
    if (kind === 'text' || kind === 'reasoning') {
      if (typeof block.text !== 'string') return { ok: false, error: 'block text must be a string' }
      if (block.text.length > MAX_BLOCK_CHARS) return { ok: false, error: `block text too long (max ${MAX_BLOCK_CHARS} chars)` }
      out.push({ kind, text: block.text })
      continue
    }
    if (kind === 'image') {
      if (!isPlainObject(block.attachment)) return { ok: false, error: 'image block needs an attachment object' }
      if (serialisedLength(block.attachment) > MAX_STRUCTURE_CHARS) return { ok: false, error: `attachment too large (max ${MAX_STRUCTURE_CHARS} chars)` }
      out.push({ kind, attachment: block.attachment })
      continue
    }
    if (!isPlainObject(block.block)) return { ok: false, error: 'other block needs a block object' }
    if (serialisedLength(block.block) > MAX_STRUCTURE_CHARS) return { ok: false, error: `block too large (max ${MAX_STRUCTURE_CHARS} chars)` }
    out.push({ kind: 'other', block: block.block })
  }
  return { ok: true, blocks: out }
}

/**
 * Normalise the tool-call ids whose rows the edited view hides.
 * @param {unknown} removedCalls
 * @returns {{ok:true, removedCalls:string[]}|{ok:false, error:string}}
 */
export function normalizeRemovedCalls(removedCalls) {
  if (removedCalls === null || removedCalls === undefined) return { ok: true, removedCalls: [] }
  if (!Array.isArray(removedCalls)) return { ok: false, error: 'removedCalls must be an array' }
  if (removedCalls.length > MAX_REMOVED_CALLS) return { ok: false, error: `too many removed calls (max ${MAX_REMOVED_CALLS})` }
  const seen = new Set()
  for (const id of removedCalls) {
    if (typeof id !== 'string') return { ok: false, error: 'each removed call id must be a string' }
    if (id.length === 0 || id.length > MAX_CALL_ID_CHARS) return { ok: false, error: `call id must be 1..${MAX_CALL_ID_CHARS} chars` }
    seen.add(id)
  }
  return { ok: true, removedCalls: [...seen] }
}
