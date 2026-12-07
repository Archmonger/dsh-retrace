/**
 * dsh-simple-chat-edit — lib/reply-blocks.js
 *
 * Pure validation for a **real** reply rewrite (no Node/platform imports, so
 * both the host business layer and the writer adapter can use it).
 *
 * A reply rewrite is no longer a display overlay: the whole turn is re-carried
 * by a `user/message` holding the original prompt verbatim, and a brand-new
 * `assistant/message` is appended with exactly the blocks the user kept. That
 * makes structural safety a *content* question, and this module is the single
 * place that answers it:
 *
 *   · the client sends **items**, never raw blocks — `{kind:'keep', index}` to
 *     carry one original block over verbatim, `{kind:'text', index, text}` to
 *     rewrite one prose block in place;
 *   · prose (`text`/`reasoning`) may be rewritten; images and unknown blocks may
 *     only be carried over untouched;
 *   · tool-call blocks can be neither rewritten nor kept: their `tool/call` and
 *     `tool/result` events are shadowed with the rest of the turn, so keeping a
 *     call would leave the transcript pointing at a result that no longer
 *     exists.
 */

/** Maximum number of blocks one rewritten reply may carry. */
export const MAX_REPLY_ITEMS = 400

/** Maximum characters of one rewritten prose block. */
export const MAX_BLOCK_CHARS = 200000

/** Maximum serialised size of one carried-over block (image / other). */
export const MAX_STRUCTURE_CHARS = 20000

/** Block types whose text may be rewritten. */
const REWRITABLE = new Set(['text', 'reasoning'])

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

function cloneJson(value) {
  try {
    return JSON.parse(JSON.stringify(value))
  } catch {
    return null
  }
}

/**
 * Build the assistant content of a rewritten reply.
 *
 * @param {unknown} items - `{kind:'keep'|'text', index, text?}` list, in the
 *   order the blocks should appear.
 * @param {unknown} originalContent - the original `message.content` array of
 *   the reply being rewritten.
 * @returns {{ok:true, content:Array<object>}|{ok:false, error:string}}
 */
export function buildReplyContent(items, originalContent) {
  if (!Array.isArray(items)) return { ok: false, error: 'items must be an array' }
  if (items.length === 0) return { ok: false, error: 'keep at least one block' }
  if (items.length > MAX_REPLY_ITEMS) {
    return { ok: false, error: `too many blocks (max ${MAX_REPLY_ITEMS})` }
  }
  if (!Array.isArray(originalContent)) {
    return { ok: false, error: 'the reply carries no content blocks' }
  }
  const content = []
  const seen = new Set()
  for (const item of items) {
    if (!isPlainObject(item)) return { ok: false, error: 'each item must be an object' }
    const index = item.index
    if (!Number.isSafeInteger(index) || index < 0 || index >= originalContent.length) {
      return { ok: false, error: `item index ${String(index)} is out of range` }
    }
    if (seen.has(index)) return { ok: false, error: `item index ${index} appears twice` }
    seen.add(index)
    const block = originalContent[index]
    if (!isPlainObject(block) || typeof block.type !== 'string') {
      return { ok: false, error: `block ${index} is not a typed block` }
    }
    if (block.type === 'tool-call') {
      return { ok: false, error: `block ${index} is a tool call; tool calls cannot survive a rewrite` }
    }
    if (item.kind === 'keep') {
      const copy = cloneJson(block)
      if (copy === null) return { ok: false, error: `block ${index} is not JSON-serialisable` }
      if (serialisedLength(copy) > MAX_STRUCTURE_CHARS) {
        return { ok: false, error: `block ${index} is larger than ${MAX_STRUCTURE_CHARS} characters` }
      }
      content.push(copy)
      continue
    }
    if (item.kind === 'text') {
      if (!REWRITABLE.has(block.type)) {
        return { ok: false, error: `block ${index} (${block.type}) cannot be rewritten` }
      }
      if (typeof item.text !== 'string' || item.text.trim().length === 0) {
        return { ok: false, error: `block ${index} needs non-empty text` }
      }
      if (item.text.length > MAX_BLOCK_CHARS) {
        return { ok: false, error: `block ${index} is longer than ${MAX_BLOCK_CHARS} characters` }
      }
      content.push({ type: block.type, text: item.text })
      continue
    }
    return { ok: false, error: `item.kind must be 'keep' or 'text' (got ${String(item.kind)})` }
  }
  return { ok: true, content }
}

/**
 * Normalise the round turn/step a rewritten reply is stamped with.
 * @param {unknown} value
 * @returns {number|null} a non-negative safe integer, or null
 */
export function normaliseTurnStep(value) {
  const n = Number(value)
  return Number.isSafeInteger(n) && n >= 0 && !Object.is(n, -0) ? n : null
}
