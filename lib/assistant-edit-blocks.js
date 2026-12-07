/**
 * dsh-simple-chat-edit — lib/assistant-edit-blocks.js
 *
 * Pure validation for edited assistant replies (no Node/platform imports, so
 * both the host-core business layer and the artifact store can use it).
 *
 * Only `text` and `reasoning` blocks are editable: a reply's tool calls,
 * images and provider-specific blocks are structure, not prose. Dropping them
 * would silently change what the transcript claims happened, so the client
 * keeps them as read-only rows and never sends them here. An edit is therefore
 * a *prose* edit of an existing reply — the structure can never become
 * unmatched.
 */

/** Maximum number of blocks one edited reply may carry. */
export const MAX_EDIT_BLOCKS = 400

/** Maximum characters of one edited block. */
export const MAX_BLOCK_CHARS = 200000

/**
 * Normalise an edited block list coming off the wire.
 * @param {unknown} blocks
 * @returns {{ok:true, blocks:Array<{kind:'text'|'reasoning', text:string}>}|{ok:false, error:string}}
 */
export function normalizeEditedBlocks(blocks) {
  if (!Array.isArray(blocks)) return { ok: false, error: 'blocks must be an array' }
  if (blocks.length > MAX_EDIT_BLOCKS) return { ok: false, error: `too many blocks (max ${MAX_EDIT_BLOCKS})` }
  const out = []
  for (const block of blocks) {
    if (!block || typeof block !== 'object') return { ok: false, error: 'each block must be an object' }
    const kind = block.kind
    if (kind !== 'text' && kind !== 'reasoning') return { ok: false, error: `unsupported block kind: ${String(kind)}` }
    if (typeof block.text !== 'string') return { ok: false, error: 'block text must be a string' }
    if (block.text.length > MAX_BLOCK_CHARS) return { ok: false, error: `block text too long (max ${MAX_BLOCK_CHARS} chars)` }
    out.push({ kind, text: block.text })
  }
  return { ok: true, blocks: out }
}
