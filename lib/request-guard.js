/**
 * dsh-simple-chat-edit — request boundary (request origin) and caller-input helpers.
 *
 * The plugin routes `/api/plugins/simple-chat-edit/*` are **unauthenticated**; the only real boundary is
 * "does the request come from loopback" (design source: the adversarial audit of external fork 0.4.79;
 * rewritten here in this repo's style, not copied wholesale). The Host header alone is not a boundary:
 * any local process can forge it, and a DNS-rebinding page makes Host and Origin **naturally match** —
 * so what must really be checked is the **socket peer address**; Host / Origin serve only as supporting
 * evidence for "is it a browser, is it same-origin".
 *
 * This module is deliberately zero-dependency (does not import the host runtime), so the transport layer
 * and tests can share the same verdicts.
 */

/** IPv4/IPv6 loopback addresses (including IPv4-mapped IPv6 forms, e.g. `::ffff:127.0.0.1` / `::ffff:7f00:1`). */
export function loopbackAddress(address) {
  if (typeof address !== 'string') return false
  let value = address.trim().toLowerCase()
  if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1)
  if (value === '::1') return true
  // Dual-stack hosts may render the peer in hex-mapped form (`::ffff:7f00:1`); convert to dotted form
  // before judging, to avoid "a legitimate local request treated as foreign" or vice versa.
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(value)
  if (mapped !== null) {
    const hi = Number.parseInt(mapped[1], 16)
    const lo = Number.parseInt(mapped[2], 16)
    return loopbackAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`)
  }
  if (value.startsWith('::ffff:')) return loopbackAddress(value.slice('::ffff:'.length))
  const parts = value.split('.')
  return parts.length === 4 && parts[0] === '127' && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
}

/** Host header → hostname (lowercased, port stripped); returns empty string when unparseable. */
export function hostNameOf(host) {
  if (typeof host !== 'string' || host.length === 0) return ''
  try {
    // URL.hostname keeps IPv6 brackets (`[::1]`); normalize to bare form so loopback checks match.
    return new URL(`http://${host}`).hostname.toLowerCase().replace(/^\[|\]$/g, '')
  } catch {
    return ''
  }
}

/** Whether the Host/Origin hostname is on the local loopback list (`localhost` and literal loopback IPs). */
export function isLoopbackHostName(name) {
  return name === 'localhost' || name === '127.0.0.1' || name === '::1'
}

/** `DSH_SIMPLE_CHAT_EDIT_ALLOW_REMOTE=1` (old name `DSH_RETRACE_ALLOW_REMOTE` still honored) ⇒ explicitly allow tunnel/LAN (escape hatch preserving the old "any origin" behavior). */
export function remoteAllowed() {
  const env = process.env
  return (env.DSH_SIMPLE_CHAT_EDIT_ALLOW_REMOTE ?? env.DSH_RETRACE_ALLOW_REMOTE) === '1'
}

/**
 * Loopback request gate. Fail-closed: reject when the socket peer is unavailable (or not loopback);
 * the Host header must also point at local loopback (when a forged Host comes in through another
 * interface, peer and Host will disagree on at least one).
 * @param {{ socket?: { remoteAddress?: string }, headers?: Record<string, string|undefined> }} req
 */
export function isLoopbackRequest(req, { allowRemote = false } = {}) {
  if (allowRemote) return true
  const peer = req?.socket?.remoteAddress
  if (!loopbackAddress(peer)) return false
  return isLoopbackHostName(hostNameOf(req?.headers?.host))
}

/** Default ports per scheme (URL normalizes default ports to empty string; restore them before comparing). */
const DEFAULT_PORTS = { 'http:': '80', 'https:': '443' }

/**
 * Same-origin gate: when a browser request carries Origin, it must be **same-origin** with Host
 * (same hostname + same port). Loopback checking is not repeated here — the Host gate
 * (isLoopbackRequest) already guarantees Host points at the local machine; once tunnel/LAN is
 * opted into by the host, Origin same-origin with Host passes.
 * Non-browser clients (curl / tests / server-side calls) carry no Origin — their legitimacy is
 * guaranteed by the Host gate, so they pass here; `Origin: null`, file://, and cross-site pages
 * are all rejected.
 * @param {string|undefined} origin request header Origin
 * @param {string|undefined} hostHeader request header Host
 */
export function originAllowed(origin, hostHeader) {
  if (typeof origin !== 'string' || origin.length === 0) return true
  let parsed
  let host
  try {
    parsed = new URL(origin)
    host = new URL(`http://${String(hostHeader ?? '').trim()}`)
  } catch {
    return false
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
  if (parsed.hostname.toLowerCase() !== host.hostname.toLowerCase()) return false
  // The Host header carries no scheme: when the port is missing, interpret it as the http default port, then compare against Origin's effective port.
  const originPort = parsed.port || DEFAULT_PORTS[parsed.protocol] || ''
  const hostPort = host.port || DEFAULT_PORTS['http:']
  return originPort === hostPort
}

/**
 * fold endpoint range validation: endpoints must be **raw safe integers**, `Number()` coercion is
 * not accepted — `Number(null) === 0`, `Number('') === 0`, `Number(true) === 1` once folded
 * "missing/bad params" into seq 0 (folding away the first node). `end` may be omitted (automatic
 * boundary, legitimate behavior unchanged); when omitted, callers with `requireEnd` true (e.g.
 * foldPreview) treat it as invalid.
 */
export function isFoldRange(args, { requireEnd = false } = {}) {
  if (args === null || typeof args !== 'object') return false
  if (!Number.isSafeInteger(args.start) || args.start < 0) return false
  if (!Object.prototype.hasOwnProperty.call(args, 'end') || args.end === undefined) return !requireEnd
  return Number.isSafeInteger(args.end) && args.end >= args.start
}

/**
 * Discard the caller-supplied `span`: span determines the surface interval the marker replaces, and
 * when client-provided it can bypass the host-side rollback-share precheck (which only counts
 * `sourceEventSeqs.length`). The host always recomputes span from the session log, so the HTTP
 * entry point does not accept caller-supplied ranges.
 */
export function withoutClientSpan(args) {
  if (args === null || typeof args !== 'object' || !Object.prototype.hasOwnProperty.call(args, 'span')) return args
  const next = { ...args }
  delete next.span
  return next
}
