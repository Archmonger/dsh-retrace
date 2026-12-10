/**
 * dsh-simple-chat-edit — Client plugin entry (published form).
 *
 * Adds to the Web conversation view:
 *  1. an action strip on assistant replies (删除 / 重新生成) via the
 *     `conversation.chat.assistant-actions` list seat,
 *  2. an action row under every user message (编辑 / 删除) with an inline
 *     editor; after a delete the deleted text is echoed into the composer,
 *  3. a `recall-marker` node that HIDES every shadowed message row from the
 *     flow (CSS `data-chat-anchor-key` rules) and renders a notice row with an
 *     optional "original input" comparison block,
 *  4. two preference toggles under Settings → General (original-input
 *     comparison row, fresh-start editing) backed by localStorage.
 *
 * Operations reach the Host through the same-origin route
 * `/api/plugins/retrace/*` registered by the Host half.
 */
import { Component, createElement, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
const codeKeyOf = (sessionId) => String(sessionId ?? '')
// Sidebar "one name per conversation": the display label is the session's single
// canonical code (never a second name for the same conversation). These two
// primitives are the client-side half of that rule; the host half is the
// `badgeMap` / `titleMap` ops in lib/index.js.
const dedupeCodeText = (text) => String(text ?? '')
const oneCodePerSession = (entries) => new Map((Array.isArray(entries) ? entries : []).map((entry, index) => [`${entry?.sessionId ?? index}`, entry]))
import { AUDIT_CONTEXT_KIND, auditContextDefinition, carrierShadowedSeqs, carrierTargetSeq, isCarrierMarkerEvent, shadowedSeqsOfAudit, spanRangeOf } from './marker-carrier.js'
import { isCompactCheckpointSource as isCompactCheckpoint, isReplacementSurfaceEvent } from './version-index.js'
import { CSS, STYLE_ID } from './client-css.js'
import { buildZip } from './zip-store.js'
import { en, isReopenBlocked, opFailureText, rollbackFailureText, zh } from './client-i18n.js'
import { configStore } from './client-config.js'

// The i18n surface stays part of this module's public exports even though the
// dictionaries now live in lib/client-i18n.js (published per-file byte limit).
export { en, isReopenBlocked, opFailureText, rollbackFailureText, zh }


export const name = 'dsh-simple-chat-edit'
// ⚠️ 只列**新基座确实存在**的客户端服务。旧名 `conversationEvents`（由已移除的
//    `@deepseek-ai/dsh-client-runtime` 提供）**已删** —— 留一个不存在的服务名在 inject 里
//    会让本插件永远不就绪，进而让整个 renderer boot 失败（实测；官方社区市场
//    自检脚本亦把"仍请求该旧 runtime"定义为**直接判错**的形态）。
//    读端在 apply 里按 `uiConversation → conversationEvents` 顺序防御性查找。
export const inject = ['slots', 'locale']

const NS = 'retrace'
const ROUTE_BASE = '/api/plugins/retrace'
const MARKER_PREFIX = 'retrace'
/**
 * Every marker-id prefix this build can recognise. `MARKER_PREFIX` is the
 * prefix NEW markers are written with; the rest are LEGACY prefixes produced
 * by earlier plugin names (dsh-message-editor). RENAME RULE: when the plugin
 * changes its identity again, keep the old prefix in this list (and in
 * LEGACY_MARKER_PREFIXES) so markers written under the previous name keep
 * rendering — recognition must never be broken by a rename.
 */
const MARKER_PREFIXES = [MARKER_PREFIX, 'message-editor']
/**
 * Legacy prefixes whose markers are treated as annotations only: the notice
 * and the "original input" reference render, but their shadowed ranges are
 * NEVER hidden. Rationale: a marker written by an older plugin name may not
 * match this build's edit semantics; hiding content based on it would
 * silently re-hide conversations the user already sees. Renames must ADD the
 * retired prefix here (soft-compat: renamed-era markers become annotations,
 * so a rename can never hide previously visible content).
 */
const LEGACY_MARKER_PREFIXES = ['message-editor']
/** Recognise any marker id this build can interpret, current or legacy. */
function isMarkerId(id) {
  return typeof id === 'string' && MARKER_PREFIXES.some((p) => id.startsWith(`${p}-`))
}
/** Whether a marker id was written under a legacy (renamed-away) prefix. */
function isLegacyMarkerId(id) {
  return typeof id === 'string' && LEGACY_MARKER_PREFIXES.some((p) => id.startsWith(`${p}-`))
}

// zh/en dictionaries + operation-failure copy: ./client-i18n.js (split out for
// the published per-file byte limit; imported and re-exported at the top).
// Preferences (storage, bounds, migration, cross-tab sync): ./client-config.js.

// ---------------------------------------------------------------------------
// Durable-surface helpers (mirror of @deepseek-ai/dsh-session/surface).
// ---------------------------------------------------------------------------
// 面判定(是否替换型面事件)不再在这里另持一份词表:直接用
// lib/version-index.js 的 `isReplacementSurfaceEvent`(它的 5 型词表与内核
// `SURFACE_EVENT_TYPES` 逐型对照,见 test/session-v4-vocab.test.js)。
// 旧的本地 3 型表会把 system/developer 的替换漏在门外。

/**
 * 「取消标记」(撤销删除,0.4.124)判定 —— **不要求 surfaceOp replace**。
 *
 * 为什么不能复用 `isReplacementSurfaceEvent`/`isCarrierMarkerEvent` 规则:
 *  · 取消标记是**单段 append**(`surfaceOp:'append'`),不是两段结构的第 2 段;
 *  · 更要紧的是**读端要抗管道**:官方事件管道可能把顶层 provenance 剥掉/截断
 *    (marker-carrier.js 文件头已登记同一现象),若规则依赖 surfaceOp 形状,一旦被剥
 *    就**没有节点** ⇒ 隐藏效果不会被取消(marker 没进 snapshot 的那条失败路径,
 *    正是 0.4.123 起 hide-miss 要抓的东西)。
 * 故规则 = `user/message` + 本插件 marker id + `data.op === 'unhide'`
 * (写入端形状见 lib/host-core.js 的 UNHIDE_* 常量;id 前缀独立,不复用 restore)。
 */
function isUnhideMarkerEvent(event) {
  return event?.type === 'user/message'
    && event.data?.op === 'unhide'
    // 前缀必须是 **unhide 段**(不是"任意 marker id"):`retrace-recall-x` 上挂一个
    // op:'unhide' 的数据不算取消标记 —— 否则一条被改坏/伪造的行就能取消别人的隐藏。
    && markerOpFromId(String(event.data?.id ?? '')) === 'unhide'
}

/**
 * 取消标记指向的目标(**读端宽进**):`cancels` 是数值 = 被取消 marker 的载体 seq;
 * 字符串 = marker id(写入端取 seq,见 host-core;id 也认,手工修过的日志不失效);
 * 也接受 `start()` 归一化后的 `{seqs, ids}` 形态(节点 data 上就是这个形态)。
 * @returns {{seqs:number[], ids:string[]}}
 */
function cancelsOf(event) {
  const raw = event?.data?.cancels
  if (Number.isSafeInteger(raw) && raw >= 0) return { seqs: [raw], ids: [] }
  if (typeof raw === 'string' && raw.length > 0) return { seqs: [], ids: [raw] }
  const list = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === 'object' ? [...(raw.seqs ?? []), ...(raw.ids ?? [])] : [])
  const seqs = []
  const ids = []
  for (const item of list) {
    if (Number.isSafeInteger(item) && item >= 0) seqs.push(item)
    else if (typeof item === 'string' && item.length > 0) ids.push(item)
  }
  return { seqs, ids }
}

// ---------------------------------------------------------------------------
// Wire call
// ---------------------------------------------------------------------------
// The published client calls the same-origin HTTP route registered by the Host
// half (`/api/plugins/retrace/*`). The generated dynamic entries were removed in
// this hard fork, so the HTTP route is the only transport.
let wire = null

/**
 * 规范会话标识缓存（客户端**同步渲染路径**的唯一来源）。
 *
 * 为什么客户端不能自己算:客户端侧只有一个 FNV 兜底模块 `badge.js`,那套值与宿主
 * 的规范码（表 + 解析器）**不是同一个值** —— 横幅用 FNV、读档点视图用宿主 op,
 * 同一会话就会显示两个码。
 * 这里由宿主 op `badgeMap` 一次下发填充;取不到返回空串（调用方显示占位）,
 * **绝不回落 FNV**。
 */
const badgeBySession = new Map()
/**
 * 去重键 = 规范化 uuid（与 `lib/identity/dedupe.js#codeKeyOf` 单一实现）。
 * 同一会话的 `session-<uuid>` / 裸 uuid 两种形态折算成同一个键。
 */
const badgeKeyOf = (id) => codeKeyOf(id)
/** 侧栏注入层重扫钩子（未装配 = no-op）。见 apply 里装配处与副作用调用点。 */
let refreshSidebarBadges = () => {}
function rememberBadge(sessionId, badge) {
  if (typeof badge !== 'string' || badge === '') return
  const key = badgeKeyOf(sessionId)
  if (key === '') return
  badgeBySession.set(key, badge)
}
function canonicalBadgeOf(sessionId) {
  const hit = badgeBySession.get(badgeKeyOf(sessionId))
  return typeof hit === 'string' ? hit : ''
}

function callOp(op, payload) {
  if (typeof wire === 'function') return wire(op, payload)
  return fetch(`${ROUTE_BASE}/${op}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...retraceConfigHeaders() },
    body: JSON.stringify(payload),
  }).then((res) => {
    if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`)
    return res.json()
  })
}

/** The localStorage plugin config, carried to the Host on every request
 * (: the host honors it per request and does not persist it). */
function retraceConfigHeaders() {
  const { versioning, git, retentionLimit, summary } = getConfig()
  return { 'x-retrace-config': JSON.stringify({ versioning, git, retentionLimit, summary }) }
}

// ---------------------------------------------------------------------------
// 删除前先暂停在飞轮次
// ---------------------------------------------------------------------------
/**
 * 现状（勘察结论，逐条 `file:行号`）：本体 host-core 写删除标记**之前**已经会
 * `ensureIdle`（`agent.cancel({kind:'user'})` + `await agent.whenIdle()`，见
 * lib/host-core.js → :215-233），但客户端此前是**直接**发 recall：
 *   ① 运行中点确认后界面没有任何"正在暂停"的反馈（弹窗先关了，只剩 chip 变灰）；
 *   ② `ensureIdle` 只看 `agent.status === 'running'`；排队中（inbox 有 pending）/
 *      后台 job / 未闭合轮这三类它不拦（四规则定义见 lib/close-guard.js）。
 * 所以客户端补一道**前置暂停**：读 host 真值 → 运行中就先调**官方停止入口**并等它
 * 真的停下（有限超时）→ 再发 recall。暂停任何形式的失败都**不阻塞删除**（host 侧
 * recall 自己还会再 ensureIdle），但一律留痕：console.warn + clientReport 宿主日志
 * +（失败/超时）界面文案。本函数**永不 reject**。
 *
 * 官方停止入口（实测源码，客户端侧唯一与"停止按钮"同源的一条）：
 *   ctx.get('sessions').binding(sessionId).session.cancel()
 *   → dsh-api-session-controller/lib/types/client/sessions/session.js
 *     `remote.session.cancel({sessionId})`
 *   → 宿主 dsh-api-session-controller/lib/index.js
 *     `agent.cancel({ kind: 'user' }, { keepInbox: true })`
 *   同一入口被官方停止按钮使用：dsh-client-ui-conversation/lib/client.js
 *   （并在 :3666-3669 转调）。注意它只回"已受理"（accepted）而**不等收尾**
 *   ⇒ 必须自己按 runningState 复查，直到 running=false 或超时。
 */
const RECALL_PAUSE_DEFAULTS = Object.freeze({ timeoutMs: 6000, pollMs: 200 })
/** 注入点（真实运行时由 apply 接线；测试用 __setRecallPauseDeps 注入 probe/interrupt/…）。 */
let recallPauseDeps = null
export function __setRecallPauseDeps(deps) { recallPauseDeps = deps ?? null }

/** 错误 → 单行可读文本（只进日志/提示，不抛）。 */
function pauseErrorText(error) {
  if (error === null || error === undefined) return 'unknown'
  if (typeof error === 'string') return error.slice(0, 200)
  const code = typeof error.code === 'string' && error.code !== '' ? `${error.code}: ` : ''
  const message = typeof error.message === 'string' && error.message !== '' ? error.message : String(error)
  return `${code}${message}`.slice(0, 200)
}

/**
 * 运行态取真值：`callOp` 的两种通道返回**信封**（`{ok, value}`：harness wire 原样、
 * HTTP `res.json()`），测试/宿主也可能直接喂 `{running}` 本体 ⇒ 两种形状都认。
 */
function runningFlagOf(payload) {
  const value = payload && typeof payload === 'object' && 'value' in payload ? payload.value : payload
  return value?.running === true
}

/**
 * 暂停一个会话的在飞轮次。**永不 reject**（fail-soft：任何失败都只是状态）。
 * @param {string} sessionId
 * @param {object} [overrides] - 覆盖注入依赖（probe/interrupt/sleep/now/timeoutMs/pollMs）。
 * @returns {Promise<{status:'idle'|'paused'|'failed'|'unavailable'|'timeout'|'unknown', detail:string}>}
 */
async function pauseRunningTurn(sessionId, overrides = {}) {
  const deps = { ...RECALL_PAUSE_DEFAULTS, ...(recallPauseDeps ?? {}), ...(overrides ?? {}) }
  const probe = typeof deps.probe === 'function' ? deps.probe : () => callOp('runningState', { sessionId })
  const sleep = typeof deps.sleep === 'function' ? deps.sleep : (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now()
  const timeoutMs = Number.isFinite(deps.timeoutMs) && deps.timeoutMs > 0 ? deps.timeoutMs : RECALL_PAUSE_DEFAULTS.timeoutMs
  const pollMs = Number.isFinite(deps.pollMs) && deps.pollMs >= 0 ? deps.pollMs : RECALL_PAUSE_DEFAULTS.pollMs
  // ① 运行中吗？读运行态失败/信封报错 = **未知** ⇒ 不猜、也不去停（保守：不打断一个没能
  //    确认在跑的会话），交给 host 侧 recall 自己的 ensureIdle；只留一条日志。
  let state = null
  try { state = await probe() } catch (error) { return { status: 'unknown', detail: pauseErrorText(error) } }
  if (state && state.ok === false) return { status: 'unknown', detail: pauseErrorText(state.error) }
  if (!runningFlagOf(state)) return { status: 'idle', detail: '' }
  // ② 中断：没有接线（宿主没有客户端会话面）= 不可用 ⇒ 留痕后照常删除。
  if (typeof deps.interrupt !== 'function') return { status: 'unavailable', detail: '' }
  try {
    const fired = await deps.interrupt(sessionId)
    if (fired && fired.ok === false) return { status: 'failed', detail: pauseErrorText(fired.error) }
  } catch (error) {
    return { status: 'failed', detail: pauseErrorText(error) }
  }
  // ③ 有限等待收尾（cancel 只回"已受理"）。复查失败 ≠ 已停：继续等，直到超时。
  const deadline = now() + timeoutMs
  let polls = 0
  while (now() < deadline && polls < 200) {
    polls += 1
    await sleep(pollMs)
    try {
      const after = await probe()
      if (after && after.ok !== false && !runningFlagOf(after)) return { status: 'paused', detail: '' }
    } catch { /* 复查失败：继续等（deadline 兜底，绝不永久卡住） */ }
  }
  return { status: 'timeout', detail: '' }
}

/** 暂停结果的界面文案键（缺键 = 成功或不需要提示）。 */
const RECALL_PAUSE_NOTICE = {
  failed: 'action.recallPauseFailed',
  unavailable: 'action.recallPauseFailed',
  timeout: 'action.recallPauseTimeout',
}

/**
 * 暂停失败/超时/不可用/未知**不许静默**：渲染器 console.warn + `clientReport`
 * （客户端进入宿主日志的唯一通道，`lib/http.js` 原样打印 `source`），与
 * reportBadgeFailure 同一双出口。诊断绝不抛回点击路径。
 */
function reportRecallPause(sessionId, outcome) {
  const line = `recall-pause ${outcome.status} session=${String(sessionId)} ${outcome.detail || ''}`.trim()
  console.warn(`[dsh-simple-chat-edit] ${line}`)
  try {
    const sent = callOp('clientReport', { id: name, source: line.slice(0, 200) })
    if (sent && typeof sent.catch === 'function') sent.catch(() => { /* log only */ })
  } catch { /* diagnostics must never break the click path */ }
}

// ---------------------------------------------------------------------------
// Plugin preferences (storage-backed, reactive)
// ---------------------------------------------------------------------------
// The store itself (bounds, migration, write-then-refresh, cross-tab sync) lives
// in ./client-config.js so it can be unit-tested with a fake storage.

function getConfig() {
  return configStore.get()
}
function setConfig(patch) {
  return configStore.set(patch)
}
function subscribeConfig(listener) {
  return configStore.subscribe(listener)
}
function useConfig() {
  const [, force] = useState(0)
  useEffect(() => subscribeConfig(() => force((x) => x + 1)), [])
  return getConfig()
}

/** resendMessageId -> the exact text that edit replaced (most recent, host-authoritative). */
const editReferences = new Map()

// ---------------------------------------------------------------------------
// Conversation node definitions
// ---------------------------------------------------------------------------
function chatNodeLike(context, kind, anchorSeq, data) {
  return {
    key: context.key,
    kind,
    id: context.id,
    target: 'chat',
    anchorSeq,
    // 【官方源码实证】: `location` 落在 turn/step ⇒ 被 TurnGroups 折进 ProcessGroup（折叠时 hidden）
    //   ⇒ 统一改用**非 turn/step** 定位（官方 contextLocation() 的等价回落 `{kind:'unresolved'}`）:
    //   `rootEntries` 对 `readPosition(...).turn === undefined` 的节点**永远是顶层 flow 条目** ⇒ 不进组、不被隐藏
    location: { kind: 'unresolved' },   // 2026-09-28 回退: matches[0] 优先导致节点消失 ⇒ 恢复原优先级(诊断仍在)
    visibility: 'visible',
    data,
  }
}

/**
 * 「会话可操作性」规则(0.4.131 起):这个会话视图是不是**子代理/子会话**。
 *
 * 实测取证(两条规则都取自官方数据面,不猜 DOM、不读内部身份表):
 *  ① **官方自己就是这么判的**(ui-subagent 里唯一的"这是子代理会话"规则):
 *     `@deepseek-ai/dsh-client-ui-subagent` `lib/client.js`
 *       `if (useSessions((state) => state.byId[sessionId]?.origin === "subagent")) return null;`
 *     —— 用于隐藏「打开子代理目录」动作。数据面 = 客户端会话列表快照,由
 *     `dsh-api-session-controller/lib/types/client/sessions/service.js`
 *     (`origin: 'subagent'`;另一条写入点 `:555-556` 同时给 `parentId`/`origin`)
 *     写入;而该行在会话被 retain 时**必定存在**:
 *     `.../sessions/service.js`
 *     (`if (this.list.getSnapshot().byId[id] === undefined && this.manager.subagentAddress(id) !== undefined) this.projectList()`),
 *     且 `resolveTarget` 在 retain 之前已 `this.addresses.set(id, address)`
 *     (`.../sessions/manager.js`)。
 *  ② 客户端会话快照的 `subagent` 字段(官方 `buildSnapshot` 产出:
 *     `.../sessions/session.js`,`subagent: this.address === undefined ? null : {...}`),
 *     官方读法:`dsh-client-ui-subagent` `lib/client.js`
 *     (`useSession((session) => session.subagent?.address)`)与 `:930`
 *     (`const subagent = owner.session?.subagent`)。
 *
 * 反例(不得误判):普通会话 `origin` 缺省、`session.subagent === null`
 * (无 address 时官方恒给 null)⇒ 返回 false。**只看 `origin`/`subagent` 两个官方字段**,
 * 刻意**不看** `parentId`/`parentSession` —— fork 出来的普通会话也带父会话血缘,
 * 拿它当子代理规则会误藏主会话的编辑入口。
 * 标准 prop 缺失(旧宿主/单测直调)⇒ 返回 false(保持既有行为,不误藏)。
 *
 * @param {{sessionId?:string, useSessions?:Function, useSession?:Function}} view
 * @returns {boolean} true = 子代理会话(general不出现)
 */
export function isSubagentSessionView({ sessionId, useSessions, useSession } = {}) {
  const id = typeof sessionId === 'string' && sessionId !== '' ? sessionId : ''
  if (id === '') return false
  try {
    if (typeof useSessions === 'function') {
      const row = useSessions((state) => state?.byId?.[id])
      if (row?.origin === 'subagent') return true
    }
  } catch { /* 服务/快照形状不认识:不判(保持既有行为) */ }
  try {
    if (typeof useSession === 'function') {
      const subagent = useSession((session) => session?.subagent)
      if (subagent !== undefined && subagent !== null) return true
    }
  } catch { /* 同上 */ }
  return false
}

/** One small action row per user-sent message (edit / delete). */
const userActionsDefinition = {
  kind: 'retrace-actions',
  target: 'chat',
  match: (event) => (
    event.type === 'user/message'
    // rc.2 下普通追加可能**不再显式**携带 surfaceOp:'append' ⇒ 缺省也按 append 处理
    && (event.surfaceOp === 'append' || event.surfaceOp === undefined)
    // 一并接受 **goal 注入轮**(source.kind='goal'，实测 177 例，同样带 id/content)
    && (event.data.source?.kind === 'user' || event.data.source?.kind === 'goal')

      ? { id: String(event.data.id), role: 'start' }
      : null
  ),
  start: (_context, match) => {
    const event = match.event
    return {
      seq: event.seq,
      time: event.time,
      messageId: String(event.data.id),
      content: event.data.content,
    }
  },
  update: (context) => context.state,
  buildViewNode: (context) => {
    if (context.state === undefined) return null
    // 回退(第二次): 实测 anchorSeq=…5 **仍不可见** ⇒ 小数锚点在 rc.2 被渲染器丢弃(或落到不可见处) ⇒ 恢复整 seq(至少"命令组内可见")
    // 回退(第3次): 锚点是"位置猜测"，改为**先分析后改** ⇒ 先回到已知可见的整 seq
    // 【依据官方源码】: 折组规则 `anchorSeq >= processStartSeq(=该轮首条用户消息 seq)`
    //   ⇒ 自建 kind 会被折进 turn-process 组(命令块)。官方 ship 的解法是 **anchorSeq = seq - .1**
    //   （dsh-client-ui-goal/lib/client.js，编目 key:'command-input'）⇒ 逃出折组、落在消息上方/紧邻。
    // 真因:
    //   官方 `processMember = !准入清单.has(kind) && **anchorSeq >= processSpec.processStartSeq**(=该轮首条用户消息 seq) && …`
    //   官方 `processHidden = foldable && processMember && !processOpen` ⇒ **已完成折叠的轮里，成员行整行 hidden**
    //   ⇒ 我方 kind 不在准入清单、且锚点 = 该用户消息 seq(**恰好等于** processStartSeq) ⇒ 每一轮都算成员行
    //   ⇒ 只有"还在进行中、未折叠"的最新一轮看得见按钮 —— 与现场现象**逐字吻合**。
    //   官方 ship 的逃生配方（dsh-client-ui-goal 的 command-input）: **anchorSeq = seq - .1**（严格小于 processStartSeq）
    //   ⇒ processMember=false ⇒ 折叠轮里也可见；配合 location={kind:'unresolved'}（顶层条目）⇒ 落在气泡上方。
    // 正解（依据官方规则 + 现场反例）:
    //   ★ 关键更正: `processStartSeq = **turn/start.seq**`（早于 user/message 的 seq！现场 turn/start=0、user=2）
    //     ⇒ 我用 `userSeq - 0.1` **仍然是 processMember** ⇒ 折叠轮里照样被藏（这就是"有些消息没有按钮"的主因）。
    //   ★ 正确组合: ① `location = {kind:'unresolved'}`（非 turn/step）⇒ `nodeTurn()` 无 ⇒ `processWindowReady=false`
    //        ⇒ **processMember 恒 false** ⇒ 永不被折组隐藏（与锚点无关）
    //     ② 锚点取 `seq + 0.1`（**排在气泡之后**）⇒ 满足"贴消息、在下方"的展示诉求
    const node = chatNodeLike(context, 'user-actions', context.state.seq, context.state)
    // 【正解·依据官方源码】:
    //   · 折组/隐藏的**唯一触发条件**是 `readPosition(...).turn !== undefined`（即 location 落在 turn/step）
    //     ⇒ `TurnGroups.rebuild` 把非 INDEPENDENT 的 turn/step 节点塞进 pending ⇒ 合成 ProcessGroup ⇒ 折叠时 processHidden
    //   · **`location = {kind:'session'}` ⇒ 永远是独立 root 条目**（chat:10857-10868 rootEntries），**不进组、不被隐藏**
    //   · 排序 = (anchorSeq, rank, originalAnchor, key.localeCompare)（chat:8205-8213）
    //     ⇒ 取 `anchorSeq = 该用户消息 seq`（= 用户节点自身锚点）⇒ 与用户节点并列，靠 key 比对定序:
    //       我们 = `15:retrace-actions…`，用户 = `13:input-message…` ⇒ `'5' > '3'` ⇒ **紧随用户气泡之后、work 披露行之前** ✅
    //   （这就是"紧贴消息"；且**不碰官方 user 渲染**，无顶替风险）
    return node
    // 一次性诊断(同一现场后续): rc.2 把我们这行归进了"命令组"(展开才见) ⇒
    // 先看清 location/anchorSeq 的**实际值**再改归组(先证据后改)。
    try {
      const g = globalThis
      if (g.__dshRetraceLocDiag !== true) {
        g.__dshRetraceLocDiag = true
        const brief = (x) => { try { return JSON.stringify(x ?? null).slice(0, 60) } catch { return '?' } }
        callOp('clientReport', { id: 'loc-diag', source: `retrace-actions 归组诊断: anchorSeq=${String(node.anchorSeq)}｜node.location=${brief(node.location)}｜start.location=${brief(context.start?.location)}｜match[0].location=${brief(context.matches?.[0]?.location)}｜turn=${brief(context.start?.turn ?? context.turn)}｜step=${brief(context.start?.step ?? context.step)}`.slice(0, 180) })
      }
    } catch { /* 诊断失败不影响渲染 */ }
    return node
  },
}

function markerOpFromId(id) {
  for (const p of MARKER_PREFIXES) {
    // 取消标记(0.4.124 撤销删除)必须**先于**其它 op 判:它挂在同一个 `retrace-`
    // 前缀上,前缀规则是 `startsWith(`${p}-unhide-`)` ⇒ 不与 recall/edit/… 相撞。
    // 与该规则成对的宿主侧同口径:lib/host-core.js 的 markerOpOfMarkerId
    // (两处各自持有,test/unhide.test.js 钉住相等)。
    if (id.startsWith(`${p}-unhide-`)) return 'unhide'
    if (id.startsWith(`${p}-recall-`)) return 'recall'
    if (id.startsWith(`${p}-edit-`)) return 'edit'
    if (id.startsWith(`${p}-regenerate-`)) return 'regenerate'
    // 回档 marker(rollback execute 写 `retrace-restore-*`)。此前不认 ⇒ 落到兜底
    // 'edit',界面把回档显示成「已编辑此消息并重新发送」。
    if (id.startsWith(`${p}-restore-`)) return 'restore'
    // 删除 marker:宿主 lib/host-core.js 的 DELETE_OP 写入,与 MARKER_OP_SEGMENTS 同口径。
    if (id.startsWith(`${p}-delete-`)) return 'delete'
    // 回复重写的载体:它**就是**那一轮的原始提问(逐字),所以下面 recallMarkerDefinition
    // 会把它排除在 marker 节点之外 —— 它必须作为一条普通用户消息显示。
    if (id.startsWith(`${p}-reply-rewrite-`)) return 'reply-rewrite'

  }
  return 'edit'
}

/**
 * Anchor node for one finalized assistant reply.
 *
 * DSH cannot replace an `assistant/message` in place (a surface replace must
 * list every shadowed node in `sourceEventSeqs`, and that event type may not
 * carry them), so a reply rewrite is a **turn rewrite**: the host re-carries
 * the turn's original prompt as a `user/message` carrier (which shadows the old
 * reply and every step of that turn) and then appends the edited reply. Nothing
 * here is display-level — this node only hosts the editor while it is open.
 */
const assistantEditDefinition = {
  kind: 'assistant-edit',
  target: 'chat',
  match: (event) => {
    if (event.type !== 'assistant/message') return null
    if (event.surfaceOp !== 'append' && event.surfaceOp !== undefined) return null
    const id = event.data?.message?.id
    // Marker carriers (recall/edit/regenerate/delete) are not replies.
    if (typeof id !== 'string' || id.length === 0 || isMarkerId(id)) return null
    return { id: `reply:${id}`, role: 'start' }
  },
  start: (_context, match) => {
    const event = match.event
    return {
      seq: event.seq,
      messageId: String(event.data.message.id),
      blocks: event.data.message.content,
    }
  },
  update: (context) => context.state,
  buildViewNode: (context) => (
    context.state === undefined
      ? null
      : chatNodeLike(context, 'assistant-edit', context.state.seq, context.state)
  ),
}

/**
 * The recall/edit/regenerate marker node. Renders a notice row and injects CSS
 * that hides every shadowed message row (they stay in the durable log as an
 * audit trail but disappear from the flow, so view and model context agree).
 * Legacy-prefix markers (written under a renamed-away plugin name) render as
 * annotations only: their shadowed ranges are never hidden, so a rename can
 * never make previously visible content disappear.
 */
const recallMarkerDefinition = {
  kind: 'recall-marker',
  target: 'chat',
  match: (event) => {
    // 取消标记(撤销删除,0.4.124)**先判**:它是单段 `surfaceOp:'append'`
    // (不是 replace)⇒ 不能落在下面的 `isReplacementSurfaceEvent` 门后面,否则
    // 取消标记永远没有节点、恢复显示不会持久(见 isUnhideMarkerEvent 的注释)。
    if (isUnhideMarkerEvent(event)) {
      return { id: `marker:${String(event.data.id)}`, role: 'start' }
    }
    if (!isReplacementSurfaceEvent(event)) return null
    if (event.type === 'assistant/message') {
      const id = event.data?.message?.id
      if (!isMarkerId(id)) return null
      return { id: `marker:${id}`, role: 'start' }
    }
    // 两段结构的第 2 段:user/message + replace + 我方 marker id
    // (规则来自 lib/marker-carrier.js,不在客户端另写一份)。
    // 回复重写的载体例外:它的内容就是那一轮的**原始提问**(逐字),整轮已被
    // 宿主重载 ⇒ 它必须像普通用户消息一样显示,而不是一条「已删除」提示行。
    // (被遮蔽的旧回复与该轮各 step 已不在模型面上,不需要这里再隐藏。)
    if (isCarrierMarkerEvent(event) && markerOpFromId(String(event.data?.id ?? '')) !== 'reply-rewrite') {
      return { id: `marker:${String(event.data.id)}`, role: 'start' }
    }
    // Compaction checkpoints are user/message replaces with the official
    // `plugin: compact` source. They are NOT our markers, but their shadow
    // range tells us which messages were compacted away — used ONLY to hide
    // the edit/recall entries for those messages (compacted rows are handled
    // by the engine itself, so the checkpoint marker renders nothing and
    // never injects hide rules).
    if (event.type === 'user/message' && isCompactCheckpoint(event.data?.source)) {
      return { id: `marker:compact:${event.seq}`, role: 'start' }
    }
    return null
  },
  start: (_context, match, reader) => {
    const event = match.event
    const compact = event.type === 'user/message' && isCompactCheckpoint(event.data?.source)
    // 载体两形态:旧形态 id 在 data.message.id,两段结构在 data.id。
    const id = compact ? '' : String(event.data?.message?.id ?? event.data?.id ?? '')
    const legacy = !compact && isLegacyMarkerId(id)
    const unhide = !compact && event.data?.op === 'unhide'
    // 被遮蔽 seq 的取值口径收敛到 marker-carrier（两段结构的顶层数组首项是审计
    // seq，须截掉）。顶层 provenance 被事件管道剥掉/截断时，客户端**只能**按 kind 取
    // 相邻上下文（reader 没有"按 seq 取任意事件"的接口）⇒ 回落到第 1 段审计上下文，
    // 再走同一个规则（区间与载体逐值相等才采用，否则视为他人写的审计段）。
    const fromProvenance = carrierShadowedSeqs(event)
    const audit = typeof reader?.previous === 'function' ? reader.previous(AUDIT_CONTEXT_KIND) : undefined
    const fromAudit = shadowedSeqsOfAudit(audit?.state, event)
    // 取消标记**不遮蔽任何节点**(它没有区间;即使顶层被剥,也绝不回落到审计上下文
    // —— 那是别的 marker 的审计段,拿它当"被遮蔽集合"会凭空隐藏内容)。
    const shadowed = (legacy || unhide) ? [] : (fromProvenance.length > 0 ? fromProvenance : fromAudit)
    return {
      seq: event.seq,
      time: event.time,
      // marker id:取消标记的取消目标可能以 id 形式写入(读端宽进)⇒ 节点上要能取到 id。
      // ⚠️ 字段名用 `markerId` 而不是 `id`:state 会成为 node.data,`id` 是框架
      // 匹配/去重可能读的通用字段(marker 节点的身份由 `match.id` 承载),不占用它。
      markerId: id,
      op: compact ? 'compaction' : markerOpFromId(id),
      legacy,
      compact,
      // 取消标记的取消目标(seq 或 id;见 cancelsOf)。
      cancels: unhide ? cancelsOf(event) : null,
      // Legacy/compact markers never hide: their shadowed range is kept for
      // the action-row suppression check (useShadowed) but empty for legacy
      // so no row is hidden and no action row is suppressed for legacy
      // markers (rename must never make visible content disappear).
      shadowedSeqs: shadowed,
      // ── 遮蔽序列的**来源账本**(0.4.124-fix)────────────────────────────────
      // 隐藏键与 notice 的 count 都由 hide-plan 侧按同一份账本解析(见 client.js
      // `shadowedSeqsFor`),所以把「解析用得到的一切」记在节点上,而不是让 plan 再猜一次:
      //  · `auditSeq`          —— 配对审计段(`compaction/prune`)的 seq;拿不到 = null。
      //    客户端**没有**「按 seq 取任意事件」的接口(uiConversation.events 只有 register;
      //    审计段是 log-only、不产出 view node)⇒ 这个 seq 只能在此处从
      //    `AUDIT_CONTEXT_KIND` 上下文读出,plan 侧据此如实上报"配对审计是否可达"。
      //  · `auditShadowedSeqs` —— 审计段自己的 `data.shadowedSeqs`(官方合法成员)。
      //    与 `shadowedSeqs` 分开存:后者是"用的那档"(provenance 优先),前者是
      //    "配对审计的原始口径" —— 顶层 provenance 被剥时它是唯一非 `slice(1)` 的来源。
      //  · `shadowedRange`     —— `surfaceOp` 的严格区间(spanRangeOf:v0/v3 双形状、
      //    键数精确 3);仅作**最后兜底**(①②都拿不到集合时按区间展开连续整数)。
      auditSeq: Number.isSafeInteger(audit?.startSeq)
        ? audit.startSeq
        : (Number.isSafeInteger(audit?.matches?.[0]?.event?.seq) ? audit.matches[0].event.seq : null),
      auditShadowedSeqs: fromAudit,
      shadowedRange: spanRangeOf(event.surfaceOp),
      // 业务溯源改由区间起点派生（editor.targetSeq 已不再落盘）；旧形态仍读 editor。
      // 与 host 侧同一实现：lib/marker-carrier.js 的 carrierTargetSeq（v0/v3 双形状 +
      // 键数/op 校验都在那里，客户端不再另写一份取值）。
      targetSeq: carrierTargetSeq(event),
      // 原文不再随载体存储（读端按需派生）⇒ 新形态此处为空：编辑「原输入」行改由
      // 本次会话内的 editReferences 映射提供，跨会话回看走恢复视图（展开逐字回填）。
      text: event.data?.editor?.text,
    }
  },
  update: (context) => context.state,
  buildViewNode: (context) => {
    if (context.state === undefined) return null
    return chatNodeLike(context, 'recall-marker', context.state.seq, context.state)
  },
}

/**
 * 测试入口：客户端 marker 定义本体（`start` 的第三参 = conversation reader，
 * 用例据此复现「顶层 provenance 被剥 ⇒ 回落审计上下文」的读端路径）。
 */


// ---------------------------------------------------------------------------
// Shared selector helpers
// ---------------------------------------------------------------------------
function textOf(content) {
  if (!Array.isArray(content)) return ''
  return content
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
}

/** The durable seq of the finalized assistant message with `messageId`. */
function useMessageSeq(useChat, messageId) {
  return useChat((snapshot) => {
    for (const node of snapshot.nodes.values()) {
      if (node.kind === 'assistant-step' && node.data?.finalNode?.messageId === messageId) {
        return node.data.finalNode.seq
      }
    }
    return undefined
  })
}

/**
 * Safety guard: a SINGLE marker that would hide more than this share of the
 * conversation's rows is refused (the marker renders as a notice only, and an
 * explicit hint explains why). Ordinary recalls/edits shadow a few rows and
 * always hide — the guard only ever trips on whole-surface operations such as
 * "edit, start a fresh conversation". History must never silently vanish.
 *
 * Note (0.4.3 regression, fixed): the previous UNION-wide guard degraded EVERY
 * marker (including fresh recalls) once the session's markers collectively
 * covered >40% of the rows — recall/edit silently stopped hiding. The guard is
 * per-marker again; a stacked-edit session still hides each replaced round,
 * and a visible hint reports how much history is hidden in total.
 */
const SHADOW_SAFETY_RATIO = 0.4

/**
 * 短会话豁免阈值（问题 B 的 client 侧另一半；
 * 09-01 
 * 小会话删除/编辑 2-4 条消息就 >40%，被误判为「大范围操作」降级为不隐藏
 * 。
 * 与 host 侧 ROLLBACK_MIN_SURFACE=20（surface 节点）同源：短会话豁免只在
 * 大会话按比例判定。20 行 ≈ 10 轮 ≈ 20 条消息，正常删除/编辑远小于此。
 */
const SHADOW_MIN_ROWS_FOR_RATIO = 20

/** 40% 降级判定（短会话豁免版）：行数足够大才按比例判定。 */
function shadowDegraded(keys, rowCount) {
  return keys !== null && rowCount > SHADOW_MIN_ROWS_FOR_RATIO && keys.length / rowCount > SHADOW_SAFETY_RATIO
}

/**
 * 整数 seq 过滤(遮蔽列表的唯一入口口径:坏值一律丢弃,NaN/字符串不进 Set)。
 * @returns {number[]}
 */
function intSeqsOf(value) {
  return Array.isArray(value) ? value.filter((seq) => Number.isSafeInteger(seq)) : []
}

/** 快照里是否有节点锚在 `seq`(诊断用:"拿到集合却没有行"到底是窗口问题还是形状问题)。 */
function nodeAtSeqIn(nodes, seq) {
  for (const node of nodes.values()) {
    if (node.kind === 'recall-marker') continue
    if (node.anchorSeq === seq) return node
    if (node.data?.seq === seq) return node
  }
  return undefined
}

/**
 * 一条 marker 的**被遮蔽序列 + 来源**(0.4.124-fix)。隐藏键与 notice 的 count 都吃这个
 * 返回值 ⇒ 两者**同源**;`hidePlanOf` 只调它一次。
 *
 * 优先级(全部逐条落在下面的分支里):
 *  ① `marker.data.shadowedSeqs` —— 读端已归一化的结果(marker `start()` 里
 *     `carrierShadowedSeqs`(顶层 provenance,截掉审计引导项)/`shadowedSeqsOfAudit`
 *     (相邻审计上下文)二选一)。非空即用,旧 carrier 形状行为逐字节不变。
 *  ② **配对审计事件** —— 审计段 seq 与它的 `data.shadowedSeqs` 由 marker `start()`
 *     记在节点上(`auditSeq`/`auditShadowedSeqs`,见那里的注释:客户端没有按 seq 取
 *     任意事件的接口,审计段也不产出 view node)。这里**先按 seq 在 nodes 里找**该审计
 *     事件(万一宿主/其他插件给它建了 view node),找不到就用节点上记的那份上下文副本
 *     ——两者是**同一个事件**,不是"猜"。
 *     ⛔ 不用 `sourceEventSeqs.slice(1)`:顶层数组被截断(缺区间起点)时那是不完整的
 *     (test/carrier-reader.test.js 情形 4 钉住这条)。
 *  ③ `shadowedRange`(`surfaceOp` 严格区间)展开连续整数 —— 最后兜底。语义上与官方面
 *     一致:区间内的面节点都被这次 replace 换出去了(重叠区间内的行由更早的 marker 负
 *     责,键进同一个 Set(重复无害))。此时 `labelCount` 用**实际命中行数**,不拿区间
 *     长度冒充"消息条数"。
 *
 * ⛔ legacy 老前缀标记一律不隐藏(重命名不改变已可见内容)⇒ 直接返回空集。
 *
 * @returns {{seqs:number[], source:'marker-data'|'paired-audit'|'surface-op'|'legacy'|'none',
 *   auditSeq:number|null, auditSeqsAvailable:boolean, auditNodeAvailable:boolean,
 *   range:boolean, labelCount:number|null}}
 */
function shadowedSeqsFor(marker, nodes) {
  const data = marker?.data ?? {}
  // ⛔ legacy 豁免:与组件层 `legacy ? null` 同一规则(这里先短路,免得 ③ 把老 marker
  //    的区间也展开成隐藏键 —— 那正是"重命名后内容凭空消失"的故障形态)。
  if (data.legacy === true) {
    return { seqs: [], source: 'legacy', auditSeq: null, auditSeqsAvailable: false, auditNodeAvailable: false, range: false, labelCount: 0 }
  }
  const auditSeq = Number.isSafeInteger(data.auditSeq) ? data.auditSeq : null
  // ① 归一化后的遮蔽列表(两段载体 / 旧形态 data.shadowedSeqs)
  const normalized = intSeqsOf(data.shadowedSeqs)
  if (normalized.length > 0) {
    return { seqs: normalized, source: 'marker-data', auditSeq, auditSeqsAvailable: false, auditNodeAvailable: false, range: false, labelCount: normalized.length }
  }
  // 配对审计事件是否在 nodes 里按 seq 找得到(诊断;当前基座里审计段是 log-only、不产出
  // view node ⇒ 一般为 false;**那不是错误**,见 start() 里的注释)。只在 ① 拿不到时才扫,
  // 正常路径(① 命中)不做这次 O(nodes) 扫描。
  const auditNode = auditSeq === null ? undefined : nodeAtSeqIn(nodes, auditSeq)
  const auditNodeAvailable = auditNode !== undefined
  // ② 配对审计事件:先按 seq 找它的 view node,再回落到节点上记的审计上下文副本
  //    (`auditShadowedSeqs`)—— 同一个事件的两种可达形态,都不是猜。
  const fromNode = intSeqsOf(auditNode?.data?.shadowedSeqs)
  if (fromNode.length > 0) {
    return { seqs: fromNode, source: 'paired-audit', auditSeq, auditSeqsAvailable: true, auditNodeAvailable, range: false, labelCount: fromNode.length }
  }
  const fromContext = intSeqsOf(data.auditShadowedSeqs)
  if (fromContext.length > 0) {
    return { seqs: fromContext, source: 'paired-audit', auditSeq, auditSeqsAvailable: true, auditNodeAvailable, range: false, labelCount: fromContext.length }
  }
  // ③ surfaceOp 区间展开(最后兜底;此时配对审计没给出任何列表 ⇒ auditSeqsAvailable=false)
  const range = data.shadowedRange
  if (range && Number.isSafeInteger(range.start) && Number.isSafeInteger(range.end) && range.end >= range.start) {
    const seqs = []
    for (let seq = range.start; seq <= range.end; seq += 1) seqs.push(seq)
    return { seqs, source: 'surface-op', auditSeq, auditSeqsAvailable: false, auditNodeAvailable, range: true, labelCount: null }
  }
  // 三档都拿不到集合(例如顶层被剥 + 审计上下文不可达 + 无区间)⇒ 空集,如实上报。
  return { seqs: [], source: 'none', auditSeq, auditSeqsAvailable: false, auditNodeAvailable, range: false, labelCount: 0 }
}

/**
 * The Turn a chat node belongs to — read from the host's OWN location index
 * (`location.turn.turn`; `@deepseek-ai/dsh-client-ui-chat/lib/client.js`
 * `locationCoordinates`) — the very object whose `.end.data.reason` the official
 * turn-process row renders from. `data.turn` carries the same number on the
 * turn-scoped states (turn-process / assistant-step / turn-tail) and is the
 * fallback when `location` is absent.
 * @returns {number|null} null = the node has no Turn affinity (session rows).
 */
function turnOfChatNode(node) {
  const located = node?.location?.turn?.turn
  if (Number.isSafeInteger(located)) return located
  const declared = node?.data?.turn
  return Number.isSafeInteger(declared) ? declared : null
}

/**
 * Chat-node kinds that are NOT a Turn's content: the official `lastContent()`
 * skips exactly these two when it answers "what is this Turn's last content
 * row" (`@deepseek-ai/dsh-client-ui-chat/lib/client.js`) — keep this rule
 * on the same definition of "content" instead of inventing a second one.
 */
const TURN_NON_CONTENT_KINDS = new Set(['turn-process', 'turn-tail'])

/**
 * Chat-node kinds contributed by THIS plugin — the three definitions registered
 * at the bottom of this file (`retrace-actions` / `retrace-reference` /
 * `recall-marker`). None of them is content of a Turn, whatever `location` the
 * host hands them (today: `{kind:'unresolved'}`).
 *
 * ⚠️ 与 `PLUGIN_PSEUDO_KINDS` **分开**声明:后者进的是 40% 遮蔽比例判定的**分母**,
 * 动它会改该判定(超出本缺陷范围)。
 */
const PLUGIN_OWNED_KINDS = new Set(['retrace-actions', 'retrace-reference', 'recall-marker'])

/**
 * Every chat-node key that should disappear when `shadowedSeqs` are recalled:
 * the shadowed message rows themselves, plus the per-turn action row (copy /
 * feedback / branch) when its finalized assistant reply is among them.
 *
 * 0.4.127 — 轮级行(turn-process)也在这里产出键。用户报的现场(展示层残留):
 * 删除一个**被中止的轮**之后,聊天里仍留着「已停止」+ 它下面那条细线。原因是
 * 那行不是按面节点锚定的:
 *   · 官方 `turnProcessDefinition.buildViewNode` 用
 *     `anchorSeq = data.controlAnchorSeq + CHAT_SYNTHETIC_SEQ_OFFSETS.processControl`
 *     (`dsh-client-ui-chat/lib/client.js`;offset = **-0.1**,同文件 :7119-7125),
 *     而 `controlAnchorSeq` 取自 `processEvidence()`(9918-9931)——assistant/attempt /
 *     tool/call / llm/retry 这些**不产生面节点**的事件,拿不到证据时回落到
 *     `turn.start.seq`(`processSpec`,:9959)⇒ 合成锚点**永远不在** `shadowedSeqs`
 *     (面节点列表)里 ⇒ 整轮内容都被遮蔽时,这行留成残留,并由
 *     `turn.end.data.reason.kind === 'aborted'` 渲染成「已停止」(6169)加底边
 *     (6130 的 `IfZI0W_root{border-bottom:.5px solid …}`)。
 * 规则(最小误伤):该轮**有内容行**,且这些内容行**全部**被遮蔽 ⇒ 连头一并藏。
 * 未遮蔽的轮、只遮了一部分的轮,一律不动(见 test/client-turn-process-hide.test.js
 * 的负向用例)。键进的是同一个集合 ⇒ CSS 注入 /「恢复显示」取消 / 40% 遮蔽比例判定全部沿用
 * 既有链路(撤销删除后该行随内容一起回来),不新增机制。
 *
 * @returns {{keys:string[], rowKeys:string[]}|null} null = 一个键都产不出。
 *   `keys` 全量(含轮级表头,进 CSS);`rowKeys` 只含被遮蔽 seq 命中的行
 *   (进 40% 遮蔽比例判定与「已删除 N 条消息」的 count,见 hidePlanOf)。
 */
function hiddenKeysFor(shadowedSeqs, nodes) {
  if (!Array.isArray(shadowedSeqs) || shadowedSeqs.length === 0) return null
  const hidden = new Set(shadowedSeqs)
  const keys = []
  const rowKeys = []
  const processKeys = new Set()
  // 轮级行与其轮内内容行的账本(判定「整轮被遮蔽」只需这两个计数)。
  const processNodes = []
  const turnRows = new Map()
  for (const node of nodes.values()) {
    if (node.kind === 'recall-marker') continue
    let covered = false
    if (node.kind === 'turn-tail') {
      // `closing` is the finalized assistant-step *data*; the message seq
      // lives on its `finalNode` (matching how the app reads `closing.finalNode.seq`).
      const closingSeq = node.data?.closing?.finalNode?.seq
      covered = typeof closingSeq === 'number' && hidden.has(closingSeq)
    } else if (node.kind === 'tool-call') {
      // Tool rows anchor at the tool/call event seq, which is a log-only
      // event and never a surface node, so it cannot appear in shadowedSeqs.
      // Match the settled result's surface seq (root.seq) instead.
      const resultSeq = node.data?.root?.seq
      covered = typeof resultSeq === 'number' && hidden.has(resultSeq)
    } else if (typeof node.anchorSeq === 'number') {
      // Pseudo rows anchor at HALF seqs to order before their message
      // (retrace-reference uses `seq - 0.5`); the shadow set holds whole
      // seqs, so map the anchor back to its integer seq before matching —
      // otherwise the original-input reference survives the message it
      // belongs to (visible residue after an edit).
      const anchored = node.anchorSeq % 1 === 0 ? node.anchorSeq : Math.ceil(node.anchorSeq)
      covered = hidden.has(anchored)
    }
    if (covered) {
      keys.push(node.key)
      // 轮级表头的键**不**进 rowKeys(它不是被某个 seq 命中的行;见 hidePlanOf 的注释)。
      if (node.kind === 'turn-process') processKeys.add(node.key)
      else rowKeys.push(node.key)
    }
    // ── 轮内内容行账本(只统计「真会渲染出来的内容行」)──────────────────────
    if (TURN_NON_CONTENT_KINDS.has(node.kind)) {
      if (node.kind === 'turn-process') processNodes.push(node)
      continue
    }
    if (PLUGIN_OWNED_KINDS.has(node.kind)) continue
    // 官方可见性规则(`isVisibleChatNode`,:7650 要求 `visibility === 'visible'`)。
    // 这里只在**显式**标 `hidden` 时排除:缺该字段的手写/第三方节点按「会渲染」计,
    // 判定方向取安全侧 —— 宁可少藏一个表头,也不能把仍有可见内容的轮的表头藏掉。
    if (node.visibility === 'hidden') continue
    if (typeof node.anchorSeq !== 'number') continue
    const turn = turnOfChatNode(node)
    if (turn === null) continue
    const entry = turnRows.get(turn) ?? { rows: 0, hiddenRows: 0 }
    entry.rows += 1
    if (covered) entry.hiddenRows += 1
    turnRows.set(turn, entry)
  }
  for (const node of processNodes) {
    const turn = turnOfChatNode(node)
    if (turn === null) continue
    const entry = turnRows.get(turn)
    if (entry === undefined || entry.rows === 0) continue
    if (entry.hiddenRows !== entry.rows) continue
    if (processKeys.has(node.key) || rowKeys.includes(node.key)) continue
    keys.push(node.key)
    processKeys.add(node.key)
  }
  if (keys.length === 0) return null
  return { keys, rowKeys }
}

/**
 * Hide plan (0.4.3 → per-marker): one snapshot pass computes every marker's
 * hidden keys and applies the safety guard to each marker INDEPENDENTLY. A
 * single normal recall/edit hides its replaced round (a few rows ≪ the
 * threshold); only a marker that would hide most of the history by itself
 * (e.g. "start a fresh conversation") degrades to notice-only. The plan also
 * reports the collective ratio so the UI can hint when stacked edits hide a
 * large share of the conversation.
 */
const EMPTY_HIDE_PLAN = Object.freeze({
  hiddenFor: () => null,
  planFor: () => null,
  unionRatio: 0,
  rowCount: 0,
  firstMarkerKey: null,
  // 诊断字段 —— 用于区分"snapshot 里
  //   没有 marker"(markerCount=0) 与"marker.key 对不上"(markerCount>0 但 planKeys 不含该 key)。
  markerCount: 0,
  planKeys: [],
  // 「该隐藏却没隐藏」的判定结果(消费侧读它上报,见
  //   judgeAndReportHideMiss)。空计划恒空数组 —— 消费侧不用再判 `markers.length===0`。
  missDetails: [],
  // 被取消的 marker 数(诊断用;取消标记把隐藏效果撤掉,不计入 union/hiddenRowKeys)。
  cancelledCount: 0,
  // No live marker ⇒ nothing is hidden, whatever the nodes are.
  isSeqHidden: () => false,
})

/**
 * Plugin pseudo-node kinds never represent a real conversation row; they must
 * not count toward the safety-ratio denominator (0.4.x review: counting them
 * diluted the 40% guard to ~55-68% of real rows).
 */
const PLUGIN_PSEUDO_KINDS = new Set(['user-actions', 'retrace-reference', 'recall-marker', 'assistant-edit'])

/** Count only REAL conversation rows (excludes the plugin's pseudo nodes). */
function realRowCount(nodes) {
  let count = 0
  for (const node of nodes.values()) {
    if (typeof node.anchorSeq === 'number' && !PLUGIN_PSEUDO_KINDS.has(node.kind)) count += 1
  }
  return count
}

// Module-level memo: the conversation snapshot reference is stable between
// events, so the hide plan (O(nodes) per pass) is computed once per snapshot
// and shared by every marker row AND every `useSeqHidden` row — same object
// reference → no re-render storm (0.4.x review: each marker row recomputed the
// whole table every snapshot).
let hidePlanCacheSnapshot = null
let hidePlanCacheValue = null
let hidePlanCacheEpoch = 0

/**
 * Markers whose carrier the host already neutralized on disk ("真正恢复" /
 * undo-delete). The host has no session-reload API: its in-memory event list
 * still carries the old replacement, so the plan would keep hiding the row even
 * though the file no longer shadows anything. This ledger (persisted, so a page
 * reload does not resurrect the hidden row) cancels those markers client-side.
 * Marker ids are globally unique, so entries never leak across sessions.
 */
const NEUTRALIZED_LEDGER_KEY = 'dsh-simple-chat-edit:neutralized'
let neutralizedMarkerIds = null
let hidePlanEpoch = 0
const ledgerListeners = new Set()

function subscribeLedger(listener) {
  ledgerListeners.add(listener)
  return () => ledgerListeners.delete(listener)
}

function ledgerVersion() {
  return hidePlanEpoch
}

/** Re-render the hide-plan consumers when the neutralized ledger changes. */
function useLedgerVersion() {
  return useSyncExternalStore(subscribeLedger, ledgerVersion, ledgerVersion)
}

function neutralizedLedger() {
  if (neutralizedMarkerIds !== null) return neutralizedMarkerIds
  neutralizedMarkerIds = new Set()
  try {
    const raw = localStorage.getItem(NEUTRALIZED_LEDGER_KEY)
    if (raw) {
      const list = JSON.parse(raw)
      if (Array.isArray(list)) for (const id of list) if (typeof id === 'string' && id !== '') neutralizedMarkerIds.add(id)
    }
  } catch {}
  return neutralizedMarkerIds
}

function markMarkerNeutralized(markerId) {
  if (typeof markerId !== 'string' || markerId === '') return
  const ledger = neutralizedLedger()
  if (ledger.has(markerId)) return
  ledger.add(markerId)
  hidePlanEpoch += 1
  for (const listener of [...ledgerListeners]) {
    try { listener() } catch {}
  }
  try {
    // Keep the ledger bounded: marker ids are small, 500 covers any realistic
    // session history; oldest first out.
    const list = [...ledger].slice(-500)
    neutralizedMarkerIds = new Set(list)
    localStorage.setItem(NEUTRALIZED_LEDGER_KEY, JSON.stringify(list))
  } catch {}
}

/**
 * Build (or reuse) the per-snapshot hide plan.
 *
 * `isSeqHidden(seq)` answers the SAME question the old per-row `rowHiddenByKey`
 * scan did — "the first non-marker node anchored at `seq` is hidden by some
 * non-degraded marker" (degraded markers hide nothing; compact markers never
 * enter `markers`) — but from this ONE plan. Routing `useSeqHidden` through the
 * plan removes the O(rows × markers × nodes) rescan that ran for every row on
 * every snapshot (measured before this: 500 rows/5 markers ≈ 6 ms,
 * 2000/20 ≈ 346 ms, 3000/30 ≈ 1.6 s per pass; the hook path only became live
 * once the action rows actually rendered).
 */
function hidePlanOf(snapshot) {
  if (hidePlanCacheSnapshot === snapshot && hidePlanCacheEpoch === hidePlanEpoch) return hidePlanCacheValue
  const nodes = snapshot.nodes
  const rowCount = realRowCount(nodes)
  const markers = []
  // 取消标记(撤销删除,0.4.124)先收集:它的 `cancels` 指向的 marker 的**全部隐藏键**
  // 都要从本计划里减掉(hiddenRowKeys / union / 该 marker 的 keys)。
  const cancelledSeqs = new Set()
  const cancelledIds = new Set()
  for (const node of nodes.values()) {
    if (node.kind !== 'recall-marker' || node.data?.op !== 'unhide') continue
    const targets = cancelsOf({ data: node.data })
    for (const seq of targets.seqs) cancelledSeqs.add(seq)
    for (const id of targets.ids) cancelledIds.add(id)
  }
  for (const node of nodes.values()) {
    if (node.kind !== 'recall-marker' || node.data?.compact) continue
    // 取消标记自己**不隐藏任何东西**(它是 append 的单段留痕)⇒ 不进 markers:
    // 否则它会污染 firstMarkerKey / planKeys(诊断),并让"无键"看起来像 hide-miss。
    if (node.data?.op === 'unhide') continue
    markers.push(node)
  }
  if (markers.length === 0) {
    hidePlanCacheSnapshot = snapshot
    hidePlanCacheEpoch = hidePlanEpoch
    hidePlanCacheValue = EMPTY_HIDE_PLAN
    return hidePlanCacheValue
  }
  const plans = new Map()
  const union = new Set()
  const hiddenRowKeys = new Set()
  // 「该隐藏却没隐藏」的证据(消费侧上报用;判定从 RecallMarkerRow 搬到这里)。
  const missDetails = []
  let cancelledCount = 0
  for (const marker of markers) {
    const cancelled = cancelledSeqs.has(marker.data?.seq)
      || (typeof marker.data?.markerId === 'string' && cancelledIds.has(marker.data.markerId))
      || (typeof marker.data?.markerId === 'string' && neutralizedLedger().has(marker.data.markerId))
    if (cancelled) {
      // 被取消:keys 恒 null ⇒ 组件层不注入任何隐藏规则、union/hiddenRowKeys 也不含它。
      // 只记 `cancelled: true` 让 notice 行显示「已恢复显示」(组件读 planFor().cancelled)。
      cancelledCount += 1
      plans.set(marker.key, { keys: null, degraded: false, cancelled: true, seqCount: 0, seqSource: 'cancelled', labelCount: null })
      continue
    }
    // 0.4.124-fix: 遮蔽序列按优先级解析(①②③,见 `shadowedSeqsFor`),不再直读
    // `marker.data.shadowedSeqs` 一个字段 —— 隐藏键与 notice 的 count 都出自这一份结果。
    const resolved = shadowedSeqsFor(marker, nodes)
    // `keys`   = 全部要藏的键(含轮级表头)⇒ 进 CSS 注入与 hiddenRowKeys;
    // `rowKeys`= 只由**被遮蔽 seq** 命中的行键 ⇒ 只有它进 40% 遮蔽比例判定与 ③ 的 count,
    //   这样"新增轮级表头键"**逐字节不改**该判定与「已删除 N 条消息」的读数
    //   (折叠闸的现行口径是"不动",见 PLUGIN_OWNED_KINDS 旁的注释)。
    const resolvedKeys = hiddenKeysFor(resolved.seqs, nodes)
    const keys = resolvedKeys === null ? null : resolvedKeys.keys
    const rowKeys = resolvedKeys === null ? null : resolvedKeys.rowKeys
    // count(「已删除 N 条消息」)与隐藏键**同源**:① 官方遮蔽列表长度;③ 区间兜底时用
    // 实际命中的行数(不拿区间长度冒充条数)⇒ null = 用不带数字的通用文案。
    const labelCount = resolved.source === 'surface-op'
      ? (rowKeys === null ? 0 : rowKeys.length)
      : resolved.labelCount
    const degraded = shadowDegraded(rowKeys, rowCount)
    plans.set(marker.key, {
      keys,
      degraded,
      // 诊断/文案同源字段(组件层读它算 label;test 断言也读它)。
      seqCount: resolved.seqs.length,
      seqSource: resolved.source,
      labelCount,
    })   // 2026-09-29(实测结论): **保留 keys**，
      //   只记录 degraded 标记 —— 由组件按 op 决定是否降级（此前这里直接置 null ⇒ 组件层无论如何都拿不到 keys ⇒ 修复落空）
    if (keys !== null) {
      // union/hiddenRowKeys 只用**被遮蔽 seq 命中的行**(rowKeys):轮级表头是这些行的
      // 函数,算进并集比只会挪动「大范围对话」提示的阈值读数,不带来真实信息。
      for (const key of rowKeys) union.add(key)
      // Degraded markers hide nothing, so only live keys enter the row lookup.
      // **降级标记的 key 也要进 hiddenRowKeys** ——
  //   否则 `isSeqHidden` 仍为假 ⇒ 连动作行都不抑制（与 :982 那半配套，缺一不可）。
  for (const key of rowKeys) hiddenRowKeys.add(key)
    }
    // ── 该隐藏却没隐藏────────────────────────────────
    // 原规则住在 RecallMarkerRow 组件里 ⇒ `markers.length === 0` 时组件根本不渲染,
    // 那条失败路径**永远没有日志**。判定搬到这里:只要有人消费隐藏计划(hidePlanOf
    // 的 memo 保证一次快照只算一次),这条就必然被看到。
    // 规则与组件原规则逐字一致:非 legacy、非 fold(折叠允许 40% 降级)、却没有任何键。
    try {
      const op = marker.data?.op
      const miss = marker.data?.legacy !== true && op !== 'fold'
        && (keys === null || keys.length === 0)
      if (miss) {
        // `why` = 如实判因(0.4.124-fix):三档解析各自失败的样子要说清,不许只留一句
        // "no-hidden-keys" —— 线上那次正是"集合拿到了、行却在窗口外"(见节点账本注释),
        // 与"集合压根没拿到"是两种完全不同的故障。
        const why = resolved.source === 'none'
          ? (resolved.auditSeq !== null && !resolved.auditSeqsAvailable ? 'audit-unreachable' : 'no-shadowed-set')
          : (resolved.seqs.length === 0 ? 'no-shadowed-set' : 'shadowed-seqs-not-in-window')
        missDetails.push({
          key: String(marker.key),
          reason: 'no-hidden-keys',
          why,
          op: String(op ?? ''),
          seq: Number.isFinite(marker.data?.seq) ? marker.data.seq : null,
          seqCount: resolved.seqs.length,
          seqSource: resolved.source,
          auditSeq: resolved.auditSeq,
          // 配对审计事件是否在 snapshot 的 nodes 里按 seq 找得到;拿不到不是错误
          // (审计段是 log-only、不产出 view node),但仍要**如实上报**,不许静默。
          auditNodeAvailable: resolved.auditNodeAvailable,
          auditSeqsAvailable: resolved.auditSeqsAvailable,
          range: resolved.range,
          degraded,
          markerCount: markers.length,
          rowCount,
        })
      }
    } catch { /* 诊断绝不打断计划计算 */ }
  }
  // `useSeqHidden` resolves the row key as the FIRST non-marker node at the seq.
  const seqToKey = new Map()
  for (const node of nodes.values()) {
    if (node.kind === 'recall-marker') continue
    if (typeof node.anchorSeq === 'number' && !seqToKey.has(node.anchorSeq)) seqToKey.set(node.anchorSeq, node.key)
  }
  hidePlanCacheSnapshot = snapshot
  hidePlanCacheEpoch = hidePlanEpoch
  hidePlanCacheValue = {
    planFor: (key) => plans.get(key) ?? null,
    hiddenFor: (key) => plans.get(key)?.keys ?? null,
    unionRatio: rowCount > 0 ? union.size / rowCount : 0,
    rowCount,
    firstMarkerKey: markers[0].key,
    // 诊断用（同 EMPTY_HIDE_PLAN 的注释）—— markers 实际看到几个、表里有哪些 key。
    markerCount: markers.length,
    planKeys: [...plans.keys()],
    missDetails,
    cancelledCount,
    isSeqHidden: (seq) => {
      if (seq === undefined || seq === null) return false
      const key = seqToKey.get(seq)
      return key !== undefined && hiddenRowKeys.has(key)
    },
  }
  return hidePlanCacheValue
}

function useMarkerHidePlan(useChat) {
  useLedgerVersion()
  return useChat((snapshot) => hidePlanOf(snapshot))
}

/**
 * True when the chat row for surface `seq` is hidden right now. Reads the
 * per-snapshot plan (see `hidePlanOf`) instead of rescanning the node map per
 * row × marker, so it is O(1) per row once the plan exists for the snapshot.
 */
function useSeqHidden(useChat, seq) {
  useLedgerVersion()
  return useChat((snapshot) => hidePlanOf(snapshot).isSeqHidden(seq))
}

/**
 * True when `seq` was shadowed by ANY recall/edit/regenerate/compaction
 * marker — the OPERATION-FEASIBILITY dimension, distinct from visual hiding:
 * a shadowed message can never be edited/recalled again (the host rejects it
 * with target-shadowed), so its action entries must be hidden even when the
 * row itself stays visible (guard-degraded or compacted).
 */
function useShadowed(useChat, seq) {
  useLedgerVersion()
  return useChat((snapshot) => {
    if (seq === undefined || seq === null) return false
    for (const node of snapshot.nodes.values()) {
      // Include compact markers: compacted messages are also un-editable.
      // A marker the host neutralized on disk no longer shadows anything.
      if (typeof node.data?.markerId === 'string' && neutralizedLedger().has(node.data.markerId)) continue
      if (node.kind === 'recall-marker' && Array.isArray(node.data?.shadowedSeqs)
        && node.data.shadowedSeqs.includes(seq)) {
        return true
      }
    }
    return false
  })
}

/**
 * 「该隐藏却没隐藏」的**消费侧**判定 + 上报(0.4.124,结构性修补)。
 *
 * 为什么搬家(独立审计的定位):原规则住在 `RecallMarkerRow` 组件体内,而
 * `hidePlanOf` 在 `markers.length === 0` 时走 `EMPTY_HIDE_PLAN`、该组件**根本不渲染**
 * ⇒ 最可能的那条失败路径(标记没进客户端 snapshot:事件被管道剥掉 / 未进窗口)
 * **永远没有日志**;而且只有 `console.warn`,宿主日志里 0 命中 ⇒ 事后无法定位。
 *
 * 现在两条出口都走:
 *   ① 渲染器 `console.warn`(人当场可见);
 *   ② `callOp('clientReport', …)` ← 客户端半进入宿主日志的**唯一**通道
 *      (lib/http.js 的 clientReport 分支原样打印 `source`)。
 *
 * 两类规则(正常路径零噪音:都没有命中就不打任何日志):
 *   ① `plan.missDetails` —— 计划里**有** marker 却没产出任何隐藏键(非 legacy/非 fold),
 *      判定已在 hidePlanOf 里算好(消费侧只读)。
 *   ② **期望账本** —— `markers.length === 0` 那条盲区:删除/编辑/重新生成**成功后**
 *      登记一条"本该隐藏 targetSeq"的期望;消费侧若在宽限期后仍看不到该行被隐藏,
 *      说明标记没进 snapshot ⇒ 上报 `marker-not-in-snapshot`。
 *      宽限期 + 只报一次(去重)= 事件推回来的正常路径不出噪音。
 */

/** 期望账本的宽限期:宿主 append → 客户端 snapshot 的推送通常在毫秒级;5s 仍没到 = 异常。 */
const HIDE_MISS_GRACE_MS = 5000

/** sessionId → Map(targetSeq, {op, at})。删除/编辑/重新生成成功后登记(见 expectHiddenRows)。 */
const hideExpectations = new Map()
/** 已上报过的规则键(去重:`plan.missDetails` 按 marker key,期望按 session|op|seq)。 */
const hideMissReported = new Set()

/**
 * 登记一条「本该隐藏 N 行」的期望(op 成功、且返回值确实报了遮蔽节点数时)。
 * @param {string} sessionId
 * @param {string} op
 * @param {number} targetSeq - 目标消息的 seq(删除/编辑 = 目标消息;重新生成 = 被重发的回复)
 * @param {number} shadowed - host 返回的遮蔽节点数(`> 0` 才算"本该隐藏")
 */
function expectHiddenRows(sessionId, op, targetSeq, shadowed) {
  try {
    if (!(Number(shadowed) > 0)) return
    if (!Number.isSafeInteger(targetSeq) || targetSeq < 0) return
    const sid = String(sessionId ?? '')
    if (sid === '') return
    let bySeq = hideExpectations.get(sid)
    if (!bySeq) { bySeq = new Map(); hideExpectations.set(sid, bySeq) }
    bySeq.set(targetSeq, { op: String(op ?? ''), at: Date.now() })
  } catch { /* 诊断账本绝不打断调用方 */ }
}

/** 两条出口(warn + clientReport);`key` 去重 ⇒ 同一规则只报一次。 */
function reportHideMiss(key, detail) {
  if (hideMissReported.has(key)) return
  hideMissReported.add(key)
  const line = `hide-miss:${detail?.reason ?? 'unknown'} ${JSON.stringify(detail ?? {})}`.slice(0, 480)
  try { console.warn(`[dsh-simple-chat-edit] ${line}`) } catch { /* 告警绝不打断渲染 */ }
  try {
    const sent = callOp('clientReport', { id: name, source: line.slice(0, 200) })
    if (sent && typeof sent.catch === 'function') sent.catch(() => { /* log only */ })
  } catch { /* 上报失败不影响业务路径 */ }
}

/**
 * 消费隐藏计划并上报「该隐藏却没隐藏」。**由消费侧组件调用**(useChat 之前不得有
 * 提前 return;UserActionsRow / AssistantActions 都在早退之前调它)。
 *
 * 判定只读快照;两条出口都**幂等**(上报按 key 去重、账本条目只清一次)⇒ 同一份
 * 快照被多行/多次消费也只留一行日志,正常路径零副作用。
 * @param {Function} useChat - 宿主注入的 chat 快照选择器
 * @param {string} sessionId
 */
function useHideMissReport(useChat, sessionId) {
  // ① 计划里已算好的 miss(有 marker 却没键)。
  useChat((snapshot) => {
    try {
      const plan = hidePlanOf(snapshot)
      for (const detail of plan.missDetails ?? []) {
        reportHideMiss(`plan:${detail.key}`, { reason: 'no-hidden-keys', ...detail })
      }
    } catch { /* 诊断绝不打断渲染 */ }
    return null
  })
  // ② 期望账本(覆盖 `markers.length === 0` 的盲区:标记没进 snapshot)。
  useChat((snapshot) => {
    try {
      const bySeq = hideExpectations.get(String(sessionId ?? ''))
      if (!bySeq || bySeq.size === 0) return null
      const plan = hidePlanOf(snapshot)
      const now = Date.now()
      for (const [targetSeq, expectation] of [...bySeq.entries()]) {
        // 被隐藏了 ⇒ 期望兑现,账本清掉(正常路径:完全无日志)。
        if (plan.isSeqHidden(targetSeq)) { bySeq.delete(targetSeq); continue }
        // 目标行不在本快照里(未加载/被窗口化)⇒ 判不了,不误报,也不清账(等它进来)。
        if (!snapshotHasSeq(snapshot, targetSeq)) continue
        if (now - expectation.at < HIDE_MISS_GRACE_MS) continue
        bySeq.delete(targetSeq)
        reportHideMiss(`expect:${sessionId}|${expectation.op}|${targetSeq}`, {
          reason: 'marker-not-in-snapshot',
          sessionId: String(sessionId ?? ''),
          op: expectation.op,
          targetSeq,
          waitedMs: now - expectation.at,
          markerCount: plan.markerCount,
          rowCount: plan.rowCount,
        })
      }
    } catch { /* 诊断绝不打断渲染(期望账本出口:盲区上报失败也只是没上报) */ }
    return null
  })
}

/** 快照里是否存在锚在该 seq 的真实对话行(判不了 vs 没隐藏的分界)。 */
function snapshotHasSeq(snapshot, seq) {
  for (const node of snapshot?.nodes?.values?.() ?? []) {
    if (node.kind === 'recall-marker') continue
    if (node.anchorSeq === seq) return true
  }
  return false
}

/**
 * The chat-node map for a `conversation.view` entry, read through the host's
 * `useChat` standard prop.
 *
 * The view components call this UNCONDITIONALLY — the `useChat` call is never
 * written inside a ternary in a component body, so the component's own hook
 * sequence does not depend on whether the prop is present. `useChat` is part of
 * the `conversation.view` standard kit on both measured host generations; a
 * host that does not supply it yields `undefined` (jumps then report
 * `no-node-source`) instead of crashing the view.
 */
const NO_CHAT_SELECTOR = () => undefined
function useChatNodes(useChat) {
  const read = typeof useChat === 'function' ? useChat : NO_CHAT_SELECTOR
  return read((snapshot) => snapshot?.nodes)
}
/** The display order of the live chat surface (for the "current path" block). */
function useChatOrder(useChat) {
  const read = typeof useChat === 'function' ? useChat : NO_CHAT_SELECTOR
  return read((snapshot) => snapshot?.order)
}

/** Collapse whitespace and cap one excerpt at `max` chars (display hint). */
function clipText(text, max = 60) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

/** Host chat-node text extraction (mirrors dsh-client-ui-chat: user `data.content`
 * blocks with `type:'text'`, assistant `data.blocks` with `kind:'text'`). */
function nodeTextOf(node) {
  const data = node?.data
  if (data === null || typeof data !== 'object') return ''
  const blocks = node.kind === 'user-message' ? data.content : data.blocks
  if (!Array.isArray(blocks)) return ''
  let out = ''
  for (const block of blocks) {
    if (block && (block.type === 'text' || block.kind === 'text') && typeof block.text === 'string') {
      out += (out ? ' ' : '') + block.text
    }
  }
  return out.replace(/\s+/g, ' ').trim()
}

/**
 * R22 — the anchor seq of the LAST live node (the newest message on the current
 * path). The quiet rows' action is PURE naviation to this seq: no rollback call,
 * no scope selector, nothing destructive. `null` when the surface is empty (the
 * button is then a no-op instead of a broken jump).
 */
function latestSeqOf(nodes, order) {
  if (!(nodes instanceof Map)) return null
  const keys = Array.isArray(order) ? order : [...nodes.keys()]
  for (let i = keys.length - 1; i >= 0; i -= 1) {
    const node = nodes.get(keys[i])
    if (node && typeof node.anchorSeq === 'number') return node.anchorSeq
  }
  return null
}

/**
 * The live current path as rounds: each `user-message` opens a round, the next
 * `assistant-step` closes it. ONLY current-surface nodes appear here (discarded
 * nodes are not in the derived surface), which is exactly why these rows are the
 * only jumpable ones. Returns [{ n, seq, question, answer }].
 */
function roundsOf(nodes, order) {
  if (!(nodes instanceof Map)) return []
  const keys = Array.isArray(order) ? order : [...nodes.keys()]
  const rounds = []
  let open = null
  for (const key of keys) {
    const node = nodes.get(key)
    if (node === undefined || node === null) continue
    if (node.kind === 'user-message') {
      if (open !== null) rounds.push(open)
      open = { n: rounds.length + 1, seq: node.anchorSeq, question: clipText(nodeTextOf(node)), answer: '' }
    } else if (node.kind === 'assistant-step' && open !== null) {
      open.answer = clipText(nodeTextOf(node))
    }
  }
  if (open !== null) rounds.push(open)
  return rounds
}

// ---------------------------------------------------------------------------
// Components
// ---------------------------------------------------------------------------

/** 删除 / 重新生成 strip inside a finalized assistant reply's IconActions row. */
// ---------------------------------------------------------------------------
// Message actions — delete + reply editing (hard-fork additions).
//
// DSH renders a user message's action row as [timestamp][copy][slot
// `conversation.chat.user-actions`][branch], and an assistant reply's as [slot
// `conversation.chat.assistant-actions`][usage]. Both rows are revealed on
// hover by core CSS, so entries registered in those slots inherit the native
// cadence; a descendant carrying `data-action-ongoing` keeps a hover-only row
// visible while it runs.
//
// Editors and dialogs cannot live inside the action row: the row is faded with
// `opacity`, and `position:fixed` descendants of a faded ancestor inherit the
// fade. So the inline editors render from the plugin's own chat nodes and the
// delete confirmation renders from the frame-wide `shell.overlay` slot.
// ---------------------------------------------------------------------------

const MSG_UI = new Map()
const MSG_UI_LISTENERS = new Set()

const msgUiKey = (sessionId, seq) => `${String(sessionId ?? '')}\u0000${String(seq ?? '')}`

function msgUiOf(sessionId, seq) {
  return MSG_UI.get(msgUiKey(sessionId, seq)) ?? null
}

function patchMsgUi(sessionId, seq, patch) {
  const key = msgUiKey(sessionId, seq)
  const next = { ...(MSG_UI.get(key) ?? {}), ...patch }
  MSG_UI.set(key, next)
  for (const listener of MSG_UI_LISTENERS) {
    try { listener() } catch { /* a listener must never break the row */ }
  }
  return next
}

/** Subscribe a component to the per-message UI store (editing / ring / dialog). */
function useMsgUi(sessionId, seq) {
  const [, bump] = useState(0)
  useEffect(() => {
    const listener = () => bump((n) => n + 1)
    MSG_UI_LISTENERS.add(listener)
    return () => { MSG_UI_LISTENERS.delete(listener) }
  }, [])
  return [msgUiOf(sessionId, seq), (patch) => patchMsgUi(sessionId, seq, patch)]
}

/** Resolve a durable user message id to its chat node (seq + content). */
function useUserMessage(useChat, messageId) {
  const snapshot = useChat((s) => s)
  return useMemo(() => {
    if (!snapshot || messageId === undefined || messageId === null) return null
    const wanted = String(messageId)
    for (const node of snapshot.nodes.values()) {
      if (node.kind !== 'user') continue
      if (node.data?.messageId === undefined || String(node.data.messageId) !== wanted) continue
      return { seq: node.data.seq, content: node.data.content }
    }
    return null
  }, [snapshot, messageId])
}

/** Resolve a durable assistant message id to its finalized chat node. */
function useAssistantMessage(useChat, messageId) {
  const snapshot = useChat((s) => s)
  return useMemo(() => {
    if (!snapshot || messageId === undefined || messageId === null) return null
    const wanted = String(messageId)
    for (const node of snapshot.nodes.values()) {
      if (node.kind !== 'assistant-step') continue
      const final = node.data?.finalNode
      if (!final || final.messageId === undefined || String(final.messageId) !== wanted) continue
      const blocks = turnBlocksOf(snapshot, node.data?.turn)
      return {
        seq: final.seq,
        blocks: blocks.length > 0 ? blocks : (final.blocks ?? []),
        nodeKey: node.key,
        turn: node.data?.turn,
      }
    }
    return null
  }, [snapshot, messageId])
}

/** Every assistant-step node of one turn, ordered by step. */
function turnStepNodes(snapshot, turn) {
  const list = []
  if (!snapshot || turn === undefined || turn === null) return list
  for (const node of snapshot.nodes.values()) {
    if (node?.kind === 'assistant-step' && node.data?.turn === turn) list.push(node)
  }
  list.sort((a, b) => (Number(a.data?.step) || 0) - (Number(b.data?.step) || 0))
  return list
}

/**
 * All blocks of one turn in render order — every step's reasoning, text and tool
 * calls. A single `assistant/message` only carries the blocks of its own step
 * (usually one reasoning + one text), so listing that message alone would hide
 * every tool call and every earlier thought of the turn.
 */
function turnBlocksOf(snapshot, turn) {
  const blocks = []
  for (const node of turnStepNodes(snapshot, turn)) {
    const list = Array.isArray(node.data?.blocks) ? node.data.blocks : []
    for (const block of list) blocks.push(block)
  }
  return blocks
}

/** The official assistant-step node for one surface seq (used to hide it). */
function assistantNodeOf(snapshot, seq) {
  if (!snapshot || typeof seq !== 'number') return null
  for (const node of snapshot.nodes.values()) {
    if (node.kind === 'assistant-step' && node.data?.finalNode?.seq === seq) return node
  }
  return null
}

/** Call identity of a `tool-call` flow node (running call or settled result). */
function toolCallOfNode(node) {
  const root = node?.data?.root
  if (!root || typeof root !== 'object') return null
  const call = root.call && typeof root.call === 'object' ? root.call : root
  const callId = call.callId ?? call.id
  if (typeof callId !== 'string' || callId.length === 0) return null
  return { callId, name: typeof call.name === 'string' ? call.name : '', argsRaw: call.argsRaw ?? call.args }
}

/** One-line argument preview for a tool row (never throws). */
function argsPreviewOf(raw) {
  try {
    const text = typeof raw === 'string' ? raw : raw === undefined || raw === null ? '' : JSON.stringify(raw)
    if (typeof text !== 'string') return ''
    const flat = text.replace(/\s+/g, ' ').trim()
    if (flat.length === 0) return ''
    return flat.length > 96 ? `${flat.slice(0, 96)}…` : flat
  } catch {
    return ''
  }
}

/**
 * Every element of one finalized assistant reply, in render order.
 *
 * Prose and images live in the message content; a tool call is a *separate*
 * `tool-call` flow row (`node.data.root`, settled result or running call), and
 * the assistant block only carries its `callId` — that id is the bridge.
 *
 * @returns {Array<{index:number, kind:string, text?:string, callId?:string,
 *   name?:string, preview?:string, rowKey?:string|null, attachment?:object, raw?:object}>}
 */
function replyElementsOf(blocks, snapshot) {
  const list = Array.isArray(blocks) ? blocks : []
  const toolRows = new Map()
  if (snapshot && snapshot.nodes && typeof snapshot.nodes.values === 'function') {
    for (const node of snapshot.nodes.values()) {
      if (node?.kind !== 'tool-call') continue
      const call = toolCallOfNode(node)
      if (call === null) continue
      toolRows.set(call.callId, {
        key: typeof node.key === 'string' ? node.key : null,
        name: call.name,
        preview: argsPreviewOf(call.argsRaw),
      })
    }
  }
  const elements = []
  for (let index = 0; index < list.length; index += 1) {
    const block = list[index]
    const kind = typeof block?.kind === 'string' ? block.kind : 'other'
    if (kind === 'tool-call') {
      const callId = typeof block.callId === 'string' ? block.callId : ''
      const row = callId.length > 0 ? toolRows.get(callId) : undefined
      elements.push({
        index,
        kind: 'tool-call',
        callId,
        name: row?.name || (typeof block.name === 'string' ? block.name : ''),
        preview: row?.preview ?? argsPreviewOf(block.argsRaw),
        rowKey: row?.key ?? null,
      })
      continue
    }
    elements.push({
      index,
      kind,
      text: kind === 'text' || kind === 'reasoning' ? String(block?.text ?? '') : '',
      attachment: kind === 'image' ? block?.attachment : undefined,
      raw: kind === 'other' ? (block?.block ?? block) : undefined,
    })
  }
  return elements
}

/** Image URL of one attachment through the host's conversation service. */
function attachmentUrlOf(sessionId, attachment) {
  try {
    if (typeof recallRefillDeps?.imageUrl !== 'function') return null
    const url = recallRefillDeps.imageUrl(sessionId, attachment)
    return typeof url === 'string' && url.length > 0 ? url : null
  } catch {
    return null
  }
}

/** Hide one official chat row (bubble or reply) without touching its content. */
function hideRowStyle(key, id) {
  if (typeof key !== 'string' || key.length === 0) return null
  const k = JSON.stringify(key)
  const css = `[data-chat-anchor-key=${k}],[data-chat-flow-key=${k}],[data-chat-node-key=${k}],[data-chat-anchor-key^=${JSON.stringify('[' + k)}],[data-chat-group-key*=${k}]{display:none!important}`
  return createElement('style', { id, dangerouslySetInnerHTML: { __html: css } })
}

const pencilGlyph = () => createElement('svg', {
  width: 14,
  height: 14,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
}, createElement('path', { d: 'M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z' }))

const trashGlyph = () => createElement('svg', {
  width: 14,
  height: 14,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
}, [
  createElement('path', { key: 'lid', d: 'M3 6h18' }),
  createElement('path', { key: 'body', d: 'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6' }),
  createElement('path', { key: 'stem', d: 'M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2' }),
  createElement('path', { key: 'left', d: 'M10 11v6' }),
  createElement('path', { key: 'right', d: 'M14 11v6' }),
])

/** One glyph button in the native action row (same metrics as the core ones). */
function iconAction(key, glyph, label, onClick, disabled, ongoing) {
  const props = {
    key,
    type: 'button',
    className: 'dsh-rt-icon',
    title: label,
    'aria-label': label,
    disabled: disabled === true,
    onClick,
  }
  if (ongoing === true) props['data-action-ongoing'] = ''
  return createElement('button', props, glyph)
}

/** Action row inside a finalized assistant reply: regenerate / edit / delete. */
function AssistantActions({ messageId, sessionId, useChat, t, useSessions, useSession }) {
  const message = useAssistantMessage(useChat, messageId)
  const seq = message?.seq
  const hidden = useSeqHidden(useChat, seq)
  const shadowed = useShadowed(useChat, seq)
  useHideMissReport(useChat, sessionId)
  const subagentView = isSubagentSessionView({ sessionId, useSessions, useSession })
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState(null)
  const [ui, patchUi] = useMsgUi(sessionId, seq)

  if (hidden || shadowed || seq === undefined || subagentView) return null

  const run = (op) => {
    if (busy) return
    setBusy(true)
    setFailure(null)
    callOp(op, { sessionId, messageId }).then((result) => {
      setBusy(false)
      if (result?.ok !== true) {
        setFailure(opFailureText(result?.error?.code, result?.error?.message || 'Operation failed; please try again', t))
        return
      }
      expectHiddenRows(sessionId, op, result.value?.seq, result.value?.shadowed)
    }, (error) => {
      setBusy(false)
      setFailure(error?.message ?? t('error.generic'))
    })
  }

  const ongoing = busy || ui?.confirm === 'delete' || ui?.replyEditing === true
  return createElement('span', { className: 'dsh-rt-strip' }, [
    iconAction('regenerate', '↻', t('action.regenerate'), () => run('regenerate'), busy, ongoing),
    iconAction('editReply', pencilGlyph(), t('action.editReplyAria'), () => patchUi({ replyEditing: true }), busy, ongoing),
    iconAction('delete', trashGlyph(), t('action.deleteAria'), () => patchUi({ confirm: 'delete' }), busy, ongoing),
    failure !== null ? createElement('span', { key: 'error', className: 'dsh-rt-error', role: 'status' }, failure) : null,
  ])
}

/** Action row inside a durable user message: edit / version ring / delete. */
function UserMessageActions({ messageId, sessionId, useChat, t }) {
  const message = useUserMessage(useChat, messageId)
  const seq = message?.seq
  const hidden = useSeqHidden(useChat, seq)
  const shadowed = useShadowed(useChat, seq)
  useHideMissReport(useChat, sessionId)
  const snapshot = useChat((s) => s)
  const lineage = useMemo(
    () => (typeof seq === 'number' ? computeLineage(snapshot, seq) : { versions: [] }),
    [snapshot, seq],
  )
  const [ui, patchUi] = useMsgUi(sessionId, seq)

  if (hidden || shadowed || seq === undefined || message === null) return null

  const versions = lineage.versions
  const lastIndex = versions.length - 1
  const rawIndex = ui?.versionIndex
  const currentIndex = rawIndex === undefined || rawIndex === null
    ? lastIndex
    : Math.max(0, Math.min(rawIndex, lastIndex))
  const ongoing = ui?.editing === true || ui?.confirm === 'delete'
  const children = [
    iconAction(
      'edit',
      pencilGlyph(),
      t('action.editAria'),
      (event) => patchUi({
        editing: true,
        draft: textOf(message.content),
        versionIndex: null,
        // 与 legacy 铅笔同构：点开前量好气泡，编辑面按真实渲染几何复刻。
        // 传本条文本：文档序错位时按文本归属找气泡，防量到相邻短消息。
        bubbleSurface: measureBubbleSurface(findBubbleForTrigger(event?.currentTarget, textOf(message.content))),
      }),
      false,
      ongoing,
    ),
  ]
  if (versions.length > 1) {
    children.push(createElement('span', { key: 'ring', className: 'dsh-rt-ring' }, [
      createElement('button', {
        key: 'prev',
        type: 'button',
        className: 'dsh-rt-ring-btn',
        title: t('ring.prev'),
        'aria-label': t('ring.prev'),
        disabled: currentIndex <= 0,
        onClick: () => patchUi({ versionIndex: Math.max(0, currentIndex - 1) }),
      }, '‹'),
      createElement('span', {
        key: 'count',
        className: 'dsh-rt-ring-count',
        title: t('ring.label', { current: currentIndex + 1, total: versions.length }),
        'aria-label': t('ring.label', { current: currentIndex + 1, total: versions.length }),
      }, `${currentIndex + 1}/${versions.length}`),
      createElement('button', {
        key: 'next',
        type: 'button',
        className: 'dsh-rt-ring-btn',
        title: t('ring.next'),
        'aria-label': t('ring.next'),
        disabled: currentIndex >= lastIndex,
        onClick: () => patchUi({ versionIndex: currentIndex + 1 >= lastIndex ? null : currentIndex + 1 }),
      }, '›'),
    ]))
  }
  children.push(iconAction('delete', trashGlyph(), t('action.deleteAria'), () => patchUi({ confirm: 'delete' }), false, ongoing))
  return createElement('span', { className: 'dsh-rt-strip' }, children)
}

/** Confirmation for a delete (reversible later via Edit History "Undo delete"). */
function DeleteDialog({ t, busy, failure, onCancel, onDelete }) {
  return createElement('div', { className: 'dsh-rt-dialog-scrim', role: 'dialog', 'aria-modal': true }, createElement('div', { className: 'dsh-rt-dialog' }, [
    createElement('div', { key: 'title', className: 'dsh-rt-dialog-title' }, t('delete.title')),
    createElement('div', { key: 'body', className: 'dsh-rt-dialog-body' }, t('delete.body')),
    createElement('div', { key: 'hint', className: 'dsh-rt-dialog-hint' }, t('delete.fromHereHint')),
    failure !== null ? createElement('div', { key: 'error', className: 'dsh-rt-error', role: 'status' }, failure) : null,
    createElement('div', { key: 'actions', className: 'dsh-rt-dialog-actions' }, [
      createElement('button', { key: 'cancel', type: 'button', className: 'dsh-rt-dialog-btn', disabled: busy, onClick: onCancel }, t('action.cancel')),
      createElement('button', { key: 'single', type: 'button', className: 'dsh-rt-dialog-btn dsh-rt-dialog-btn-danger', disabled: busy, onClick: () => onDelete('single') }, t('delete.onlyThis')),
      createElement('button', { key: 'from', type: 'button', className: 'dsh-rt-dialog-btn dsh-rt-dialog-btn-danger', disabled: busy, onClick: () => onDelete('from') }, t('delete.fromHere')),
    ]),
  ]))
}

/**
 * Second confirmation for an edit that would shadow a large part of the
 * conversation (host returns `rollback-guide` + `needsConfirm`). The count is
 * the exact number of messages the user is about to lose from the view.
 */
function LargeEditDialog({ t, busy, failure, shadowed, onCancel, onConfirm }) {
  return createElement('div', { className: 'dsh-rt-dialog-scrim', role: 'dialog', 'aria-modal': true }, createElement('div', { className: 'dsh-rt-dialog' }, [
    createElement('div', { key: 'title', className: 'dsh-rt-dialog-title' }, t('edit.largeTitle')),
    createElement('div', { key: 'body', className: 'dsh-rt-dialog-body' }, t('edit.largeBody', { n: shadowed })),
    createElement('div', { key: 'hint', className: 'dsh-rt-dialog-hint' }, t('edit.largeHint')),
    failure !== null ? createElement('div', { key: 'error', className: 'dsh-rt-error', role: 'status' }, failure) : null,
    createElement('div', { key: 'actions', className: 'dsh-rt-dialog-actions' }, [
      createElement('button', { key: 'cancel', type: 'button', className: 'dsh-rt-dialog-btn', disabled: busy, onClick: onCancel }, t('action.cancel')),
      createElement('button', { key: 'confirm', type: 'button', className: 'dsh-rt-dialog-btn dsh-rt-dialog-btn-danger', disabled: busy, onClick: onConfirm }, t('edit.largeConfirm')),
    ]),
  ]))
}

/**
 * Frame-wide dialog host. Registered in `shell.overlay` because the action row
 * fades its whole subtree (opacity) — a dialog rendered there would be
 * invisible, and a scroll container would clip a fixed layer anyway.
 */
/**
 * Third confirmation: the edit/rewrite is legal for the surface, but the
 * history that stays behind already exceeds the model window (host returns
 * `capacity-guard` + `needsConfirm`). Sending it will most likely be rejected
 * upstream, so the user decides explicitly instead of getting a raw 400.
 */
function CapacityDialog({ t, busy, failure, tokens, window, onCancel, onConfirm }) {
  return createElement('div', { className: 'dsh-rt-dialog-scrim', role: 'dialog', 'aria-modal': true }, createElement('div', { className: 'dsh-rt-dialog' }, [
    createElement('div', { key: 'title', className: 'dsh-rt-dialog-title' }, t('edit.capacityTitle')),
    createElement('div', { key: 'body', className: 'dsh-rt-dialog-body' }, t('edit.capacityBody', { tokens, window })),
    createElement('div', { key: 'hint', className: 'dsh-rt-dialog-hint' }, t('edit.capacityHint')),
    failure !== null ? createElement('div', { key: 'error', className: 'dsh-rt-error', role: 'status' }, failure) : null,
    createElement('div', { key: 'actions', className: 'dsh-rt-dialog-actions' }, [
      createElement('button', { key: 'cancel', type: 'button', className: 'dsh-rt-dialog-btn', disabled: busy, onClick: onCancel }, t('action.cancel')),
      createElement('button', { key: 'confirm', type: 'button', className: 'dsh-rt-dialog-btn dsh-rt-dialog-btn-danger', disabled: busy, onClick: onConfirm }, t('edit.capacityConfirm')),
    ]),
  ]))
}

function MessageDialogOverlay({ t }) {
  const [, bump] = useState(0)
  useEffect(() => {
    const listener = () => bump((n) => n + 1)
    MSG_UI_LISTENERS.add(listener)
    return () => { MSG_UI_LISTENERS.delete(listener) }
  }, [])

  let pending = null
  for (const [key, state] of MSG_UI) {
    const confirm = state?.confirm
    if (confirm === 'delete' || confirm === 'large' || confirm === 'capacity') { pending = { key, state }; break }
  }
  if (pending === null) return null

  const parts = pending.key.split('\u0000')
  const sessionId = parts[0]
  const seq = Number(parts[1])
  const state = pending.state
  const close = () => patchMsgUi(sessionId, seq, { confirm: null, confirmBusy: false, confirmFailure: null })

  if (state.confirm === 'large') {
    // 大幅遮蔽确认可以来自两个入口:消息编辑(editAndResend)与回复重写
    // (rewriteReply)。确认后**原样重放**那次请求,只补 confirmLargeSpan —— 因此
    // 对话框只记住 op + args,不重复业务判断。
    const confirmOp = state.confirmOp === 'rewriteReply' ? 'rewriteReply' : 'editAndResend'
    const confirmArgs = confirmOp === 'rewriteReply'
      ? { ...(state.confirmArgs ?? {}), confirmLargeSpan: true }
      : {
        sessionId,
        messageId: state.confirmMessageId,
        text: state.confirmText ?? '',
        confirmLargeSpan: true,
      }
    const confirmLarge = () => {
      if (state.confirmBusy === true) return
      patchMsgUi(sessionId, seq, { confirmBusy: true, confirmFailure: null })
      callOp(confirmOp, confirmArgs).then((result) => {
        if (result?.ok !== true) {
          patchMsgUi(sessionId, seq, {
            confirmBusy: false,
            confirmFailure: opFailureText(result?.error?.code, result?.error?.message ?? null, t) ?? t('edit.largeFailed'),
          })
          return
        }
        expectHiddenRows(sessionId, confirmOp, result.value?.seq, result.value?.shadowed)
        patchMsgUi(sessionId, seq, {
          confirm: null,
          confirmBusy: false,
          confirmFailure: null,
          editing: false,
          replyEditing: false,
          versionIndex: null,
        })
      }, (error) => {
        patchMsgUi(sessionId, seq, { confirmBusy: false, confirmFailure: error?.message ?? t('edit.largeFailed') })
      })
    }
    return createPortal(createElement(LargeEditDialog, {
      t,
      busy: state.confirmBusy === true,
      failure: state.confirmFailure ?? null,
      shadowed: Number(state.confirmShadowed) || 0,
      onCancel: close,
      onConfirm: confirmLarge,
    }), document.body)
  }

  if (state.confirm === 'capacity') {
    // 同一套"原样重放"机制:确认后只补 confirmCapacity,业务判断仍留在 Host。
    const capacityOp = state.confirmOp === 'rewriteReply' ? 'rewriteReply' : 'editAndResend'
    const capacityArgs = capacityOp === 'rewriteReply'
      ? { ...(state.confirmArgs ?? {}), confirmCapacity: true }
      : {
        sessionId,
        messageId: state.confirmMessageId,
        text: state.confirmText ?? '',
        confirmCapacity: true,
      }
    const confirmCapacity = () => {
      if (state.confirmBusy === true) return
      patchMsgUi(sessionId, seq, { confirmBusy: true, confirmFailure: null })
      callOp(capacityOp, capacityArgs).then((result) => {
        if (result?.ok !== true) {
          patchMsgUi(sessionId, seq, {
            confirmBusy: false,
            confirmFailure: opFailureText(result?.error?.code, result?.error?.message ?? null, t) ?? t('edit.capacityFailed'),
          })
          return
        }
        expectHiddenRows(sessionId, capacityOp, result.value?.seq, result.value?.shadowed)
        patchMsgUi(sessionId, seq, {
          confirm: null,
          confirmBusy: false,
          confirmFailure: null,
          editing: false,
          replyEditing: false,
          versionIndex: null,
        })
      }, (error) => {
        patchMsgUi(sessionId, seq, { confirmBusy: false, confirmFailure: error?.message ?? t('edit.capacityFailed') })
      })
    }
    return createPortal(createElement(CapacityDialog, {
      t,
      busy: state.confirmBusy === true,
      failure: state.confirmFailure ?? null,
      tokens: Number(state.confirmTokens) || 0,
      window: Number(state.confirmWindow) || 0,
      onCancel: close,
      onConfirm: confirmCapacity,
    }), document.body)
  }

  const remove = (scope) => {
    if (state.confirmBusy === true) return
    patchMsgUi(sessionId, seq, { confirmBusy: true, confirmFailure: null })
    // `from` is already confirmed by this dialog (it states that everything
    // after the message goes too), so the Host's large-span guard is satisfied
    // explicitly instead of raising a second confirmation.
    callOp('deleteMessage', { sessionId, seq, scope, confirmLargeSpan: scope === 'from' }).then((result) => {
      if (result?.ok !== true) {
        patchMsgUi(sessionId, seq, {
          confirmBusy: false,
          confirmFailure: opFailureText(result?.error?.code, result?.error?.message ?? null, t) ?? t('delete.failed'),
        })
        return
      }
      expectHiddenRows(sessionId, 'delete', result.value?.seq, result.value?.shadowed)
      close()
    }, (error) => {
      patchMsgUi(sessionId, seq, { confirmBusy: false, confirmFailure: error?.message ?? t('delete.failed') })
    })
  }
  // Portal to <body>: the overlay slot lives inside the Chat panel, whose
  // ancestors establish a containing block for fixed layers, so a dialog drawn
  // there is neither viewport-centred nor dimmed. A body portal is the only way
  // to get a true modal.
  return createPortal(createElement(DeleteDialog, {
    t,
    busy: state.confirmBusy === true,
    failure: state.confirmFailure ?? null,
    onCancel: close,
    onDelete: remove,
  }), document.body)
}

/**
 * Element-by-element editor for one assistant reply.
 *
 * Every element of the reply is listed — reasoning, text, tool calls, images —
 * and each one carries a keep checkbox, so anything can be removed from the
 * displayed reply. Only prose is editable; a tool call, image or unknown block
 * is shown read-only. The header toggles the whole list at once.
 */
function ReplyEditor({ t, sessionId, seq, blocks, snapshot, onClose, patchUi }) {
  const elements = useMemo(() => replyElementsOf(blocks, snapshot), [blocks, snapshot])
  const [kept, setKept] = useState(() => elements.map(() => true))
  const [drafts, setDrafts] = useState(() => elements.map((element) => element.text ?? ''))
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState(null)

  const allKept = kept.every((flag) => flag !== false)

  // 保存 = **真实重写**:宿主把整轮换成「原提问 + 改写后的回复」,旧回复与该轮每个
  // step 一并离开模型面。这里只送 items(保留/改写 + 原块下标),结构合法性由宿主裁决。
  const submit = (items) => {
    if (busy) return
    // `blockCount` 让宿主拒绝「编辑器打开后被改过的回复」:投影块与
    // 日志里的 message.content 若不同长,按 index 保留就会保错块。
    const args = { sessionId, seq, items, blockCount: Array.isArray(blocks) ? blocks.length : 0 }
    setBusy(true)
    setFailure(null)
    callOp('rewriteReply', args).then((result) => {
      setBusy(false)
      if (result?.ok === true) {
        expectHiddenRows(sessionId, 'rewriteReply', result.value?.seq, result.value?.shadowed)
        onClose()
        return
      }
      const error = result?.error ?? {}
      // 大幅遮蔽(会连带删掉很多条消息)⇒ 走同一个「确认」对话框,而不是红字报错。
      if (error.code === 'rollback-guide' && error.needsConfirm === true) {
        patchUi({
          confirm: 'large',
          confirmOp: 'rewriteReply',
          confirmArgs: args,
          confirmShadowed: Number(error.shadowed) || 0,
          confirmBusy: false,
          confirmFailure: null,
        })
        return
      }
      // 容量预检:这次重写留下的历史本身就超过模型窗口 ⇒ 让用户先看清楚再决定。
      if (error.code === 'capacity-guard' && error.needsConfirm === true) {
        patchUi({
          confirm: 'capacity',
          confirmOp: 'rewriteReply',
          confirmArgs: args,
          confirmTokens: Number(error.tokens) || 0,
          confirmWindow: Number(error.window) || 0,
          confirmBusy: false,
          confirmFailure: null,
        })
        return
      }
      setFailure(opFailureText(error.code, error.message ?? null, t) ?? t('replyEdit.failed'))
    }, (error) => {
      setBusy(false)
      setFailure(error?.message ?? t('replyEdit.failed'))
    })
  }

  const save = () => {
    if (busy) return
    const items = []
    elements.forEach((element, position) => {
      if (kept[position] === false) return
      if (element.kind === 'text' || element.kind === 'reasoning') {
        const text = drafts[position] ?? ''
        if (text.trim().length === 0) return
        items.push({ kind: 'text', index: element.index, text })
        return
      }
      items.push({ kind: 'keep', index: element.index })
    })
    if (items.length === 0) {
      setFailure(t('replyEdit.empty'))
      return
    }
    submit(items)
  }

  const rows = elements.map((element, position) => {
    const keep = kept[position] !== false
    let label = t('replyEdit.other')
    if (element.kind === 'reasoning') label = t('replyEdit.reasoning')
    else if (element.kind === 'text') label = t('replyEdit.text')
    else if (element.kind === 'tool-call') label = element.name.length > 0 ? `${t('replyEdit.toolCall')} · ${element.name}` : t('replyEdit.toolCall')
    else if (element.kind === 'image') label = t('replyEdit.image')

    const head = createElement('div', { key: 'head', className: 'dsh-rt-reply-element-head' }, [
      createElement('span', { key: 'label', className: 'dsh-rt-reply-element-label' }, label),
      createElement('span', { key: 'leader', className: 'dsh-rt-reply-leader', 'aria-hidden': true }),
      createElement('input', {
        key: 'keep',
        type: 'checkbox',
        className: 'dsh-rt-reply-check',
        checked: keep,
        title: t('replyEdit.keepHint'),
        'aria-label': `${t('replyEdit.keepHint')} ${label}`,
        onChange: (event) => {
          const value = event.target.checked
          setKept((prev) => prev.map((flag, i) => (i === position ? value : flag)))
        },
      }),
    ])

    let body = null
    if (element.kind === 'text' || element.kind === 'reasoning') {
      body = createElement('textarea', {
        key: 'input',
        className: 'dsh-rt-reply-textarea',
        value: drafts[position] ?? '',
        rows: 4,
        'data-keep': keep ? '1' : '0',
        onChange: (event) => {
          const value = event.target.value
          setDrafts((prev) => prev.map((text, i) => (i === position ? value : text)))
        },
      })
    } else if (element.kind === 'image') {
      const url = attachmentUrlOf(sessionId, element.attachment)
      body = url === null
        ? createElement('div', { key: 'preview', className: 'dsh-rt-reply-preview' }, t('replyEdit.image'))
        : createElement('img', { key: 'preview', className: 'dsh-rt-reply-thumb', src: url, alt: '' })
    } else {
      const preview = element.kind === 'tool-call' ? (element.preview.length > 0 ? element.preview : t('replyEdit.toolCall')) : t('replyEdit.other')
      body = createElement('div', { key: 'preview', className: 'dsh-rt-reply-preview', 'data-keep': keep ? '1' : '0' }, preview)
    }

    return createElement('div', {
      key: `element-${position}`,
      className: 'dsh-rt-reply-element',
      'data-keep': keep ? '1' : '0',
    }, [head, body])
  })

  return createElement('div', { className: 'dsh-rt-reply-editor' }, [
    createElement('div', { key: 'head', className: 'dsh-rt-reply-editor-head' }, [
      createElement('div', { key: 'title', className: 'dsh-rt-reply-editor-title' }, t('replyEdit.title')),
      createElement('button', {
        key: 'toggle',
        type: 'button',
        className: 'dsh-rt-reply-toggle',
        disabled: busy || elements.length === 0,
        onClick: () => setKept(elements.map(() => !allKept)),
      }, allKept ? t('replyEdit.unselectAll') : t('replyEdit.selectAll')),
    ]),
    createElement('div', { key: 'body', className: 'dsh-rt-reply-editor-body' }, t('replyEdit.body')),
    createElement('div', { key: 'blocks', className: 'dsh-rt-reply-blocks' }, rows),
    failure !== null ? createElement('div', { key: 'error', className: 'dsh-rt-error', role: 'status' }, failure) : null,
    createElement('div', { key: 'actions', className: 'dsh-rt-reply-editor-actions' }, [
      createElement('button', { key: 'cancel', type: 'button', className: 'dsh-rt-dialog-btn', disabled: busy, onClick: onClose }, t('action.cancel')),
      createElement('button', { key: 'save', type: 'button', className: 'dsh-rt-dialog-btn dsh-rt-dialog-btn-primary', disabled: busy, onClick: save }, t('replyEdit.save')),
    ]),
  ])
}

/**
 * Hosts the reply editor for one finalized assistant reply.
 *
 * The rewrite itself is a real surface change (the host re-carries the turn and
 * appends the edited reply), so this node owns **no** rendered state of its own:
 * it draws the editor while `ui.replyEditing` is set and hides the official row
 * underneath it, and renders nothing at all otherwise.
 */
function AssistantEditNode({ node, sessionId, useChat, t }) {
  const seq = node.data?.seq
  const snapshot = useChat((s) => s)
  const [ui, patchUi] = useMsgUi(sessionId, seq)
  const assistantNode = useMemo(() => assistantNodeOf(snapshot, seq), [snapshot, seq])

  if (ui?.replyEditing !== true) return null

  const turn = assistantNode?.data?.turn
  const turnBlocks = useMemo(() => turnBlocksOf(snapshot, turn), [snapshot, turn])
  const blocks = turnBlocks.length > 0
    ? turnBlocks
    : (assistantNode?.data?.finalNode?.blocks ?? node.data?.blocks ?? [])
  // 编辑整轮 ⇒ 这一轮每个 step 的行(思考/工具/答复)都先藏起来,编辑器独占该轮。
  const stepNodes = turnStepNodes(snapshot, turn)
  const hides = stepNodes.length > 0
    ? stepNodes.map((stepNode) => hideRowStyle(stepNode.key, `dsh-rt-assistant-hide-${seq}-${stepNode.data?.step ?? 0}`))
    : [hideRowStyle(assistantNode?.key ?? null, `dsh-rt-assistant-hide-${seq}`)]
  return createElement('div', { className: 'dsh-rt-edited-reply' }, [
    ...hides,
    createElement(ReplyEditor, {
      key: 'editor',
      t,
      sessionId,
      seq,
      blocks,
      snapshot,
      patchUi,
      onClose: () => patchUi({ replyEditing: false }),
    }),
  ])
}

/**
 * 用户消息操作行的**同行对齐参数**（只读测量；不写 DOM、不碰官方布局）。
 *
 * 官方用户消息操作行（`[时间戳][复制]`）在**上一个** flow 节点内部；本行是紧随其后的
 * 独立 flow 节点。要视觉并成一行需要两组量：
 *   · `deltaY` —— 本行纵向平移到官方行同一基线的位移（官方行 top − 本行 top）；
 *   · `officialMarginRight` —— 官方行左移让位的宽度（本行宽度 + 8px 间距），
 *     让出右侧位置 ⇒ 视觉顺序 `[时间戳][复制][重发][删除]`。
 * 找不到官方行 / 量不到（旧宿主、非浏览器环境）⇒ 降级
 * `{ deltaY: 0, officialMarginRight: '', official: null }`（调用方保持自然文档流：
 * 紧贴官方行下方一行、右对齐，不加 transform、不动官方样式）。
 *
 * @param {object|null} ourRow 本行根元素
 * @returns {{deltaY:number, officialMarginRight:string, official:object|null}}
 */
export function inlineActionsPlacement(ourRow) {
  const FALLBACK = { deltaY: 0, officialMarginRight: '', official: null }
  try {
    if (!ourRow || typeof ourRow.getBoundingClientRect !== 'function') return FALLBACK
    const flow = typeof ourRow.closest === 'function' ? ourRow.closest('[data-chat-flow-kind]') : null
    const prev = flow === null || flow === undefined ? null : flow.previousElementSibling
    const official = prev && typeof prev.querySelector === 'function' ? prev.querySelector('[data-clock]') : null
    if (!official || typeof official.getBoundingClientRect !== 'function') return FALLBACK
    const ourRect = ourRow.getBoundingClientRect()
    const officialRect = official.getBoundingClientRect()
    const deltaY = officialRect.top - ourRect.top
    const width = ourRect.width
    if (!Number.isFinite(deltaY) || !Number.isFinite(width)) return FALLBACK
    return {
      deltaY: Math.round(deltaY),
      officialMarginRight: `${Math.max(0, Math.round(width + 8))}px`,
      official,
    }
  } catch {
    return FALLBACK
  }
}

// ---------------------------------------------------------------------------
// 删除回填（文本 + 图片）—— 客户端侧：把被删除消息里的图片重新放进输入框
// ---------------------------------------------------------------------------
/**
 * 依赖注入面（真实运行时由 apply 接线；测试可注入 mock ⇒ 单测不依赖真宿主）：
 *   · `sessionOf(sessionId)` → 会话对象（`readAttachment(attachmentId)`，读图字节）；
 *   · `conversation()` → `createDrafts(sessionId, files)` 的持有者（包内部方法）；
 *   · `imageUrl(sessionId, attachment)` → 旧宿主的 `uiConversation.imageUrl` 兜底（blob/data URL）。
 */
let recallRefillDeps = null
/** 测试/装配注入点（`apply` 接线；不注入 ⇒ 图片回填降级为"只回填文本 + 提示"）。 */
export function __setRecallRefillDeps(deps) { recallRefillDeps = deps ?? null }

/** 宿主接受的图片 MIME（与客户端图片草稿路径同一准入清单）。 */
const RECALL_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

/** 消息 content 里的全部图片块（**不过滤**；缺 attachmentId 的由调用方计入降级原因）。 */
function recallImageBlocks(content) {
  const blocks = Array.isArray(content) ? content : []
  return blocks.filter((block) => block?.type === 'image')
}

/** 图片块是否带持久 attachmentId（没有就读不到字节）。 */
function hasAttachmentId(block) {
  return typeof block?.attachment?.attachmentId === 'string' && block.attachment.attachmentId !== ''
}

// 每个会话的回填代号：后发的删除/回填把代号 +1 ⇒ 先发的晚到结果直接丢弃
// （防旧回填覆盖新回填；文本回填在进入异步前同步完成 ⇒ 后到回填不覆盖用户新输入）。
const recallRefillTokens = new Map()
function beginRecallRefillToken(sessionId) {
  const key = String(sessionId ?? '')
  const next = (recallRefillTokens.get(key) ?? 0) + 1
  recallRefillTokens.set(key, next)
  return next
}
function isCurrentRecallRefillToken(sessionId, token) {
  return recallRefillTokens.get(String(sessionId ?? '')) === token
}

/**
 * 读一张图片的字节（首选会话 `readAttachment`；旧宿主回退 `uiConversation.imageUrl` → fetch → blob）。
 * @param {{preferImageUrl?: boolean}} [options] `offloaded` 块优先走 URL 兜底
 */
async function recallImageBytes(sessionId, attachment, { preferImageUrl = false } = {}) {
  const deps = recallRefillDeps
  if (deps === null || deps === undefined) return null
  const readFromSession = async () => {
    try {
      const session = typeof deps.sessionOf === 'function' ? deps.sessionOf(sessionId) : null
      if (!session || typeof session.readAttachment !== 'function') return null
      const result = await session.readAttachment(attachment.attachmentId)
      if (result?.ok === true && result.value?.data) {
        return { data: result.value.data, meta: result.value.attachment ?? attachment }
      }
      reportBadgeFailure('recallRefill', `readAttachment 失败: ${result?.error?.message ?? result?.error?.code ?? 'unknown'}`)
    } catch (error) {
      reportBadgeFailure('recallRefill', `readAttachment 异常: ${error?.message ?? error}`)
    }
    return null
  }
  const readFromUrl = async () => {
    try {
      if (typeof deps.imageUrl !== 'function') return null
      const url = await deps.imageUrl(sessionId, attachment)
      if (typeof url !== 'string' || url === '') return null
      const response = await fetch(url)
      if (!response || response.ok === false) {
        reportBadgeFailure('recallRefill', `imageUrl 取字节失败: HTTP ${response?.status ?? 'unknown'}`)
        return null
      }
      const blob = await response.blob()
      return { data: new Uint8Array(await blob.arrayBuffer()), meta: { ...attachment, mediaType: attachment.mediaType ?? blob.type } }
    } catch (error) {
      reportBadgeFailure('recallRefill', `imageUrl 兜底异常: ${error?.message ?? error}`)
      return null
    }
  }
  return preferImageUrl
    ? (await readFromUrl()) ?? (await readFromSession())
    : (await readFromSession()) ?? (await readFromUrl())
}

/** 释放失败路径创建的草稿附件（官方同路径也会释放；不释放会残留附件与预览 URL）。 */
function releaseRecallDrafts(conversation, drafts) {
  if (!Array.isArray(drafts) || drafts.length === 0) return false
  try {
    if (typeof conversation?.releaseDraftAttachments !== 'function') {
      reportBadgeFailure('recallRefill', 'releaseDraftAttachments 不可用 ⇒ 草稿附件未清理')
      return false
    }
    conversation.releaseDraftAttachments(drafts)
    return true
  } catch (error) {
    reportBadgeFailure('recallRefill', `释放草稿附件失败: ${error?.message ?? error}`)
    return false
  }
}

/**
 * 删除成功后回填输入框：文本 + 图片。
 *
 * 顺序与降级（不阻断删除、不静默）：
 *   1. **文本先同步写**（消掉"晚到 setDraft 覆盖用户新输入"的窗口）；缺 `setDraft` ⇒ 降级提示 + 宿主日志；
 *   2. 图片：读字节 → `new File` → `conversation.createDrafts` → `inputActions.addAttachments(ids) === true`；
 *      `addAttachments` 拒绝/抛错 ⇒ `releaseDraftAttachments` 释放这次创建的草稿；
 *   3. 缺 `attachmentId` / 类型不支持 / 读取失败 / 缺 API ⇒ 各自计入降级原因（页面提示取最高优先级 + 宿主日志）；
 *   4. 每步 await 后校验 per-session token：被更新的一次删除取代 ⇒ 丢弃旧回填（不再加附件）。
 *
 * @returns {Promise<{status:string, images:number, attached:number, notices:string[]}>}
 */
async function refillRecallInput({ sessionId, content, text, inputActions, token }) {
  const notices = []
  const canWriteText = Boolean(inputActions && typeof inputActions.setDraft === 'function')
  const wantsText = typeof text === 'string' && text !== ''
  // ① 文本先写（同步）：异步阶段不再写 draft ⇒ 后到的回填不覆盖用户新输入。
  if (wantsText) {
    if (canWriteText) inputActions.setDraft(text)
    else {
      reportBadgeFailure('recallRefill', 'inputActions.setDraft 不可用 ⇒ 文本未回填（降级）')
      notices.push('action.recallTextUnavailable')
    }
  }
  const blocks = recallImageBlocks(content)
  const withId = blocks.filter(hasAttachmentId)
  const missing = blocks.length - withId.length
  if (missing > 0) {
    reportBadgeFailure('recallRefill', `${missing} 张图片缺 attachmentId ⇒ 未能回填（降级）`)
    notices.push('action.recallImagesMissing')
  }
  if (withId.length === 0) {
    return { status: notices.length > 0 ? 'degraded' : 'no-images', images: 0, attached: 0, notices }
  }
  const deps = recallRefillDeps
  let conversation = null
  try { conversation = deps !== null && deps !== undefined && typeof deps.conversation === 'function' ? deps.conversation() : null } catch (error) {
    reportBadgeFailure('recallRefill', `conversation 服务不可用: ${error?.message ?? error}`)
  }
  const canAdd = Boolean(inputActions && typeof inputActions.addAttachments === 'function')
  if (!conversation || typeof conversation.createDrafts !== 'function' || !canAdd) {
    reportBadgeFailure('recallRefill', 'conversation/createDrafts/addAttachments 不可用 ⇒ 图片未回填（降级）')
    if (!notices.includes('action.recallImagesUnsupported')) notices.push('action.recallImagesUnsupported')
    return { status: 'degraded', images: withId.length, attached: 0, notices }
  }
  const files = []
  let unsupported = 0
  let unreadable = 0
  for (const block of withId) {
    const attachment = block.attachment
    const declared = String(attachment.mediaType ?? '').toLowerCase()
    const read = await recallImageBytes(sessionId, attachment, { preferImageUrl: block.offloaded === true })
    if (read === null) { unreadable += 1; continue }
    const readType = String(read.meta?.mediaType ?? '').toLowerCase()
    const mediaType = RECALL_IMAGE_TYPES.has(readType) ? readType : (RECALL_IMAGE_TYPES.has(declared) ? declared : '')
    if (mediaType === '') {
      unsupported += 1
      reportBadgeFailure('recallRefill', `不支持的图片类型: ${readType || declared || 'unknown'} ⇒ 未能回填（降级）`)
      continue
    }
    const name = typeof attachment.name === 'string' && attachment.name !== ''
      ? attachment.name
      : `image.${mediaType.slice('image/'.length)}`
    try {
      files.push(new File([read.data], name, { type: mediaType }))
    } catch (error) {
      reportBadgeFailure('recallRefill', `构造 File 失败: ${error?.message ?? error}`)
      unreadable += 1
    }
  }
  // 被更新的一次删除取代 ⇒ 旧回填不再加附件（避免覆盖新草稿栏）。
  if (!isCurrentRecallRefillToken(sessionId, token)) {
    reportBadgeFailure('recallRefill', '回填已被更新的删除取代 ⇒ 丢弃旧结果')
    return { status: 'stale', images: withId.length, attached: 0, notices }
  }
  let attached = 0
  if (files.length > 0) {
    let drafts = []
    try { drafts = conversation.createDrafts(sessionId, files) || [] } catch (error) {
      reportBadgeFailure('recallRefill', `注册草稿附件失败: ${error?.message ?? error}`)
      drafts = []
    }
    const draftsList = Array.isArray(drafts) ? drafts : []
    let ids = draftsList.map((draft) => draft?.id).filter((id) => typeof id === 'string' && id !== '')
    // Dangling attachment ids (live report): `inputActions.addAttachments(ids)` appends whatever ids it is
    // given without consulting the draft registry (official impl: phase gate ⇒
    // `attachmentIds = [...attachmentIds, ...ids]` ⇒ true). An id that
    // createDrafts never registered would therefore be SENT with the message and
    // fail later as a dangling attachment. Verify resolvability here, before the
    // ids reach the composer; anything unresolvable stays out of the send and is
    // reported (host log + visible notice) instead of passing silently.
    let dangling = 0
    let danglingDrafts = []
    if (ids.length > 0) {
      const resolve = conversation.resolveDraftAttachments
      if (typeof resolve === 'function') {
        let live = null
        try { live = resolve.call(conversation, ids) } catch (error) {
          reportBadgeFailure('recallRefill', `草稿附件可解析性校验失败: ${error?.message ?? error}`)
        }
        if (Array.isArray(live)) {
          const liveIds = new Set(live.map((item) => item?.id).filter((id) => typeof id === 'string' && id !== ''))
          const kept = ids.filter((id) => liveIds.has(id))
          dangling = ids.length - kept.length
          if (dangling > 0) {
            reportBadgeFailure('recallRefill', `${dangling}/${ids.length} 个草稿附件不可解析（注册表无此 id）⇒ 未随消息发出（降级）`)
            if (!notices.includes('action.recallImagesUnresolved')) notices.push('action.recallImagesUnresolved')
            // Released AFTER the accept decision: the kept drafts belong to the
            // composer then, and a full rejection releases everything anyway.
            danglingDrafts = draftsList.filter((draft) => typeof draft?.id === 'string' && !liveIds.has(draft.id))
          }
          ids = kept
        } else {
          // Registry view unavailable (throwing host): keep the legacy path, but
          // leave a host-log line so "unverified" never looks like "verified".
          reportBadgeFailure('recallRefill', '宿主未返回草稿注册表视图 ⇒ 附件 id 可解析性未校验（按旧路径继续）')
        }
      } else {
        reportBadgeFailure('recallRefill', '宿主未提供 resolveDraftAttachments ⇒ 附件 id 可解析性未校验（按旧路径继续）')
      }
    }
    let accepted = false
    if (ids.length > 0) {
      try { accepted = inputActions.addAttachments(ids) === true } catch (error) {
        reportBadgeFailure('recallRefill', `加入草稿附件失败: ${error?.message ?? error}`)
      }
    }
    if (accepted && ids.length > 0) attached = ids.length
    else releaseRecallDrafts(conversation, draftsList)
    if (attached > 0 && danglingDrafts.length > 0) releaseRecallDrafts(conversation, danglingDrafts)
  }
  if (unsupported > 0 && !notices.includes('action.recallImagesUnsupportedType')) notices.push('action.recallImagesUnsupportedType')
  if (unreadable > 0 || attached < files.length) {
    if (!notices.includes('action.recallImagesFailed')) notices.push('action.recallImagesFailed')
  }
  const status = notices.length === 0 && attached === withId.length ? 'ok' : 'degraded'
  return { status, images: withId.length, attached, notices }
}

/** 编辑 / 删除 action row under one user message; delete echoes into the composer. */
/**
 * Walk the edit lineage of a user message: the original text plus each re-send
 * produced by an `edit` marker. Returns versions oldest->newest so the ring can
 * show `< i/m >` and preview each version.
 *
 * Marker `text` is empty for new-shape markers (the original is no longer carried
 * in the marker), so version text comes from the plugin's own `user-actions`
 * nodes (which still hold the message content in the snapshot).
 */
function computeLineage(snapshot, seq) {
  if (!snapshot || !snapshot.nodes || typeof seq !== 'number') return { versions: [] }
  const textBySeq = new Map()
  const edits = []
  for (const node of snapshot.nodes.values()) {
    if (node.kind === 'user-actions' && typeof node.data?.seq === 'number') {
      textBySeq.set(node.data.seq, textOf(node.data.content))
    } else if (node.kind === 'recall-marker' && node.data && node.data.op === 'edit' && !node.data.compact && !node.data.legacy) {
      const ts = node.data.targetSeq
      if (typeof ts === 'number') edits.push({ seq: node.data.seq, targetSeq: ts })
    }
  }
  if (!textBySeq.has(seq)) return { versions: [] }
  // 版本链只认「这次编辑自己的重发」:每条 edit 标记之后紧跟的那条用户消息才是它的
  // 新版本。旧写法「取当前 seq 之前最近的 edit 标记」会把毫不相干的编辑也算进每一条
  // 后续消息 ⇒ 计数器凭空 +1(分叉后重新载入历史时尤其明显:被遮蔽的原消息仍在
  // 快照里,任何编辑过的位置之后的消息都会挂上一个幽灵版本)。
  const ordered = [...textBySeq.keys()].sort((a, b) => a - b)
  const resendOf = new Map()
  for (const marker of edits) {
    const next = ordered.find((s) => s > marker.seq)
    if (next !== undefined) resendOf.set(marker.seq, next)
  }
  const chain = [seq]
  const seen = new Set([seq])
  let cursor = seq
  for (let guard = 0; guard < 500; guard += 1) {
    let best = null
    for (const marker of edits) {
      if (resendOf.get(marker.seq) === cursor && !seen.has(marker.targetSeq) && textBySeq.has(marker.targetSeq)) {
        if (best === null || marker.seq > best.seq) best = marker
      }
    }
    if (best === null) break
    chain.push(best.targetSeq)
    seen.add(best.targetSeq)
    cursor = best.targetSeq
  }
  chain.reverse()
  return { versions: chain.map((s) => ({ seq: s, text: textBySeq.get(s) ?? '' })) }
}

/**
 * Anchor keys of the official (non-plugin) nodes at this message's anchorSeq,
 * so the bubble can be hidden while the inline editor replaces it.
 */
function collectBubbleKeys(snapshot, seq) {
  if (!snapshot || !snapshot.nodes || typeof seq !== 'number') return []
  const keys = []
  for (const node of snapshot.nodes.values()) {
    if (node.anchorSeq === seq && typeof node.key === 'string' && !PLUGIN_PSEUDO_KINDS.has(node.kind)) keys.push(node.key)
  }
  return keys
}

/**
 * dsh-simple-chat-edit: the per-message action row. Upstream's text "Edit" /
 * "Recall" chips are gone. In their place is the anthropic/chatgpt-style icon UI:
 *   - a pencil glyphicon that opens the inline editor (the editor replaces the
 *     bubble while editing);
 *   - a version ring `< n/m >` that cycles through this message's edit-lineage
 *     versions (the original text plus each re-send) and previews each version.
 * The user-side recall chip is intentionally dropped (upstream already removed
 * the assistant-side recall entry).
 */
/**
 * Inline editor for one durable user message.
 *
 * The action row itself lives in the native `conversation.chat.user-actions`
 * slot (see `UserMessageActions`); this node only renders what cannot live
 * inside that faded row: the editor that replaces the bubble, the version
 * preview and the transient status lines.
 */

/**
 * The edit box.
 *
 * Deliberately NOT auto-growing. The editor renders inside the chat flow, so
 * every height change re-lays-out the conversation: the host viewport's scroll
 * anchoring reacts (preserve / history-prepend) and the chat visibly creeps on
 * each keypress (worst when the scroll position is not at the bottom). The
 * surface is instead pinned to the original bubble's height at open, and this
 * textarea scrolls internally once the draft outgrows it — the flow height (and
 * therefore the scroll position) never changes while typing.
 */
function EditTextarea({ value, onChange, onKeyDown, className, autoFocus, ...rest }) {
  const ref = useRef(null)
  useEffect(() => {
    const el = ref.current
    if (!el || autoFocus !== true) return
    // Focus WITHOUT scrolling the chat: a plain focus() (what React's
    // autoFocus does) scrolls the edited row into view — in a long conversation
    // that can jump to the very top, which then triggers the host's history
    // paging and a large scroll correction on the first keypress.
    try {
      el.focus({ preventScroll: true })
    } catch {
      el.focus()
    }
  }, [autoFocus])
  return createElement('textarea', {
    ...rest,
    ref,
    value,
    onChange,
    onKeyDown,
    className,
    rows: 1,
    style: { flex: '1 1 auto', minHeight: 0, height: 'auto', overflowY: 'auto', overflowX: 'hidden', resize: 'none' },
  })
}

/**
 * 编辑面与原始气泡的像素级匹配：在点击铅笔的那一刻量一次真实气泡
 * （`[data-message-bubble]`）的**渲染结果** —— 宽度、内边距、边框、圆角、
 * 字体度量（字重/字号/行高/字族）与背景色 —— 然后把同一组盒模型属性
 * 内联到编辑面上。不做任何样式猜测：上游 DSH 无论怎么改气泡的 CSS
 * （宽度策略、padding、圆角 token、字号），编辑面都会跟着变。
 * 必须在**打开编辑器之前**量：编辑态会隐藏原气泡（display:none ⇒ 宽 0），
 * 量完的结果随 patchUi 存进本条消息的 UI store，编辑面再读回来。
 * 唯一故意不同处：背景色（区分"正在编辑"）+ 右下角 Cancel/Send 按钮。
 * 背景色用气泡自己的计算值掺入少量正文字色（深色系变亮、浅色系变暗），
 * 两个主题都可见且不猜上游 token。量不到（SSR/测试环境）⇒ 返回 null，
 * 编辑面退回 lib/client-css.js 里的静态近似样式。
 *
 * @param {Element|null} bubble 原始气泡元素（`[data-message-bubble]`）
 * @returns {{width:string,padding:string,border:string,borderRadius:string,font:string,background:string}|null}
 */
function measureBubbleSurface(bubble) {
  try {
    if (!bubble || typeof bubble.getBoundingClientRect !== 'function') return null
    const rect = bubble.getBoundingClientRect()
    if (!rect || !(rect.width > 0)) return null
    const cs = bubble.ownerDocument?.defaultView?.getComputedStyle
      ? bubble.ownerDocument.defaultView.getComputedStyle(bubble)
      : window.getComputedStyle(bubble)
    const px = (v) => (v && v !== 'auto' ? v : '')
    const bg = cs.backgroundColor
    const solid = !!bg && bg !== 'transparent' && !/rgba\([^)]*0\s*\)$/.test(bg)
    return {
      width: `${Math.round(rect.width)}px`,
      height: `${Math.round(rect.height)}px`,
      padding: [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map(px).join(' '),
      border: `${cs.borderTopWidth} ${cs.borderTopStyle} ${cs.borderTopColor}`,
      borderRadius: px(cs.borderTopLeftRadius),
      font: `${cs.fontWeight} ${cs.fontSize}/${cs.lineHeight} ${cs.fontFamily}`,
      background: solid
        ? `color-mix(in srgb, ${bg} 88%, var(--dsw-alias-label-primary, #808080))`
        : 'var(--dsw-alias-interactive-bg-hover-solid, var(--dsw-alias-bg-elevated))',
    }
  } catch {
    return null
  }
}

/**
 * 找"触发按钮所属的那条用户消息"的气泡：气泡在文档序里总是**紧邻在触发点
 * 之前**（原生 user-actions 插槽画在气泡行之后、伪节点行也在消息节点之后）。
 * 触发点若在气泡内部（操作行嵌进气泡）⇒ 取包含它的最近气泡。取文档序中
 * 最后一个**在前**的气泡即本条消息的气泡；没有任何在前的气泡 ⇒ null，
 * 编辑面退回静态近似。DOCUMENT_POSITION_PRECEDING 常量 = 2。
 * 文档序假设会被宿主重挂载/流式追加打破：一旦错位，"最近在前"量到的是
 * **相邻短消息**的气泡（几十 px 宽）⇒ 编辑面塌缩成 min-content 窄条、
 * Cancel/Send 行溢出。所以先按**文本归属**找气泡：候选须以本条消息文本
 * （空白归一后前 28 字）开头且当前有布局；多个命中取垂直位置离触发点
 * 最近的。无文本命中才退回上面的文档序旧逻辑（空文本消息等场景不变）。
 */
function findBubbleForTrigger(el, expectedText) {
  try {
    if (!el || typeof el.compareDocumentPosition !== 'function' || !el.ownerDocument) return null
    const own = el.closest('[data-message-bubble]')
    if (own) return own
    const norm = (v) => String(v ?? '').replace(/\s+/g, ' ').trim()
    const want = norm(expectedText).slice(0, 28)
    if (want) {
      const tRect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null
      let textBest = null
      let bestDy = Infinity
      for (const b of el.ownerDocument.querySelectorAll('[data-message-bubble]')) {
        if (!norm(b.textContent).startsWith(want)) continue
        const r = typeof b.getBoundingClientRect === 'function' ? b.getBoundingClientRect() : null
        if (!r || !(r.width > 0)) continue
        if (!tRect) { if (!textBest) textBest = b; continue }
        const dy = Math.abs((r.top + r.bottom) / 2 - (tRect.top + tRect.bottom) / 2)
        if (dy < bestDy) { bestDy = dy; textBest = b }
      }
      if (textBest) return textBest
    }
    let best = null
    for (const b of el.ownerDocument.querySelectorAll('[data-message-bubble]')) {
      if (el.compareDocumentPosition(b) & 2) best = b
    }
    return best
  } catch {
    return null
  }
}

function UserActionsRow({ node, sessionId, useChat, inputActions, t, useSessions, useSession }) {
  const { seq, messageId, content } = node.data
  const hidden = useSeqHidden(useChat, seq)
  const shadowed = useShadowed(useChat, seq)
  useHideMissReport(useChat, sessionId)
  const subagentView = isSubagentSessionView({ sessionId, useSessions, useSession })
  const config = useConfig()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState(null)
  const [reopenBlocked, setReopenBlocked] = useState(false)
  const [pausing, setPausing] = useState(false)
  const [pauseNotice, setPauseNotice] = useState(null)
  const [refillNotice, setRefillNotice] = useState(null)
  const busyRef = useRef(false)
  const snapshot = useChat((s) => s)
  const [ui, patchUi] = useMsgUi(sessionId, seq)
  const editing = ui?.editing === true
  const rowRef = useRef(null)
  // 编辑面几何：铅笔的 onClick 在打开编辑器前量好气泡并写进本条消息的 UI
  // store（原生插槽铅笔与本行 legacy 铅笔都写这里）；null ⇒ 静态 CSS 近似。
  const bubbleSurface = (ui?.bubbleSurface && typeof ui.bubbleSurface === 'object') ? ui.bubbleSurface : null
  const draft = typeof ui?.draft === 'string' ? ui.draft : ''
  const versionIndex = ui?.versionIndex ?? null
  const lineage = useMemo(() => computeLineage(snapshot, seq), [snapshot, seq])
  const versions = lineage.versions
  const lastIndex = versions.length - 1
  const currentIndex = versionIndex === null ? lastIndex : Math.max(0, Math.min(versionIndex, lastIndex))
  const viewingLatest = currentIndex >= lastIndex
  const bubbleHideKeys = useMemo(
    () => (editing ? collectBubbleKeys(snapshot, seq) : []),
    [snapshot, seq, editing],
  )

  if (hidden || shadowed || subagentView) return null

  const setDraft = (value) => patchUi({ draft: value })
  const openEditor = (event) => {
    // 量气泡必须在编辑态生效前（编辑态隐藏原气泡）：用触发按钮定位它所属的
    // 气泡，量完连同编辑态一起写进 store，编辑面与触发它的是同一个气泡。
    const trigger = event?.currentTarget ?? rowRef.current
    patchUi({
      editing: true,
      draft: textOf(content),
      versionIndex: null,
      bubbleSurface: measureBubbleSurface(findBubbleForTrigger(trigger, textOf(content))),
    })
    setFailure(null)
    setReopenBlocked(false)
  }
  const closeEditor = () => {
    patchUi({ editing: false, bubbleSurface: null })
    setFailure(null)
    setReopenBlocked(false)
  }

  const settle = (result, op, extra = {}) => {
    setBusy(false)
    if (!result || result.ok !== true) {
      const code = result?.error?.code
      // Large-edit guard: the Host refuses to shadow a big slice of the
      // conversation until the user has seen how many messages it removes.
      // Show the confirmation instead of an error string.
      if (code === 'rollback-guide' && result?.error?.needsConfirm === true) {
        setFailure(null)
        setReopenBlocked(false)
        patchUi({
          confirm: 'large',
          confirmShadowed: Number(result.error.shadowed) || 0,
          confirmText: typeof extra?.text === 'string' ? extra.text : draft,
          confirmMessageId: messageId,
          confirmBusy: false,
          confirmFailure: null,
        })
        return
      }
      // 容量预检:编辑后留下的历史超过模型窗口 ⇒ 先确认,再决定是否硬发。
      if (code === 'capacity-guard' && result?.error?.needsConfirm === true) {
        setFailure(null)
        setReopenBlocked(false)
        patchUi({
          confirm: 'capacity',
          confirmTokens: Number(result.error.tokens) || 0,
          confirmWindow: Number(result.error.window) || 0,
          confirmText: typeof extra?.text === 'string' ? extra.text : draft,
          confirmMessageId: messageId,
          confirmBusy: false,
          confirmFailure: null,
        })
        return
      }
      setFailure(opFailureText(code, result?.error?.message ?? null, t))
      setReopenBlocked(op === 'editAndResend' && extra.roundOnly !== true && isReopenBlocked(code))
      return
    }
    setReopenBlocked(false)
    if (result.value?.markerT1Broken === true) setFailure(t('marker.t1Broken'))
    expectHiddenRows(sessionId, op, result.value?.seq, result.value?.shadowed)
    if (op !== 'editAndResend') return

    if (result.value?.resendMessageId && result.value?.originalText !== undefined) {
      editReferences.set(result.value.resendMessageId, result.value.originalText)
    }
    patchUi({ editing: false, versionIndex: null })
    if (recallImageBlocks(content).length === 0) return

    const token = beginRecallRefillToken(sessionId)
    refillRecallInput({ sessionId, content, text: '', inputActions, token }).then((outcome) => {
      if (!isCurrentRecallRefillToken(sessionId, token)) return
      const noticeKey = outcome?.noticeKey ?? 'action.editImagesToDraft'
      setRefillNotice(t(noticeKey))
    }, (error) => {
      if (!isCurrentRecallRefillToken(sessionId, token)) return
      reportBadgeFailure('recallRefill', { sessionId, message: error?.message ?? null })
      setRefillNotice(t('action.recallImagesFailed'))
    })
  }

  const run = (op, extra = {}) => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setFailure(null)
    setReopenBlocked(false)
    callOp(op, { sessionId, messageId, ...extra }).then((result) => {
      busyRef.current = false
      settle(result, op, extra)
    }, (error) => {
      busyRef.current = false
      setBusy(false)
      setFailure(error?.message ?? t('error.generic'))
    })
  }

  const submitEdit = () => {
    const text = draft
    if (!config.stopOnEdit) {
      run('editAndResend', { text })
      return
    }
    setPausing(true)
    setPauseNotice(null)
    setRefillNotice(null)
    pauseRunningTurn(sessionId).then((outcome) => {
      setPausing(false)
      const noticeKey = RECALL_PAUSE_NOTICE[outcome.status]
      if (noticeKey) setPauseNotice(t(noticeKey))
      if (outcome.status !== 'idle' && outcome.status !== 'paused') reportRecallPause(sessionId, outcome)
      run('editAndResend', { text })
    }, (error) => {
      setPausing(false)
      reportRecallPause(sessionId, { status: 'failed', detail: pauseErrorText(error) })
      run('editAndResend', { text })
    })
  }

  const bubbleHideCss = bubbleHideKeys.length === 0 ? null : bubbleHideKeys.map((key) => {
    const k = JSON.stringify(key)
    return `[data-chat-anchor-key=${k}],[data-chat-flow-key=${k}],[data-chat-node-key=${k}],[data-chat-anchor-key^=${JSON.stringify('[' + k)}],[data-chat-group-key*=${k}]{display:none!important}`
  }).join('')

  // 宽度下限：即便量到异常窄的气泡（或未来出现新的测量错位），编辑面也
  // 必须容得下 Cancel+Send 按钮行（左右 padding 32 + 双按钮加间距约 176）
  // 而不被挤出；真实气泡几乎总是宽于此值，下限只在病态测量时生效。
  const bubbleSurfaceWidth = Number.parseFloat(bubbleSurface?.width)
  const bubbleSurfaceHeight = Number.parseFloat(bubbleSurface?.height)
  // Room for at least two text lines plus the Cancel/Send row; a bubble shorter
  // than that would leave the textarea no usable height.
  const editorSurfaceHeight = Number.isFinite(bubbleSurfaceHeight) ? Math.max(bubbleSurfaceHeight, 96) : 96
  const editorSurfaceStyle = bubbleSurface === null ? null : {
    width: Number.isFinite(bubbleSurfaceWidth) ? `${Math.max(bubbleSurfaceWidth, 208)}px` : bubbleSurface.width,
    height: `${editorSurfaceHeight}px`,
    boxSizing: 'border-box',
    maxWidth: 'none',
    overflow: 'hidden',
    padding: bubbleSurface.padding,
    border: bubbleSurface.border,
    borderRadius: bubbleSurface.borderRadius || undefined,
    font: bubbleSurface.font,
    background: bubbleSurface.background,
  }
  const editor = editing ? createElement('div', {
    key: 'editor',
    className: 'dsh-rt-editor',
    style: editorSurfaceStyle ?? undefined,
  }, [
    createElement(EditTextarea, {
      key: 'textarea',
      className: 'dsh-rt-textarea',
      'aria-label': t('action.editAria'),
      value: draft,
      autoFocus: true,
      onChange: (event) => setDraft(event.target.value),
      onKeyDown: (event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          closeEditor()
          return
        }
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
          event.preventDefault()
          if (!busy && !pausing && draft.trim().length > 0) submitEdit()
        }
      },
    }),
    createElement('div', { key: 'buttons', className: 'dsh-rt-editor-buttons' }, [
      createElement('button', {
        key: 'cancel',
        type: 'button',
        className: 'dsh-rt-editor-cancel',
        disabled: busy || pausing,
        onClick: closeEditor,
      }, t('action.cancel')),
      reopenBlocked ? null : createElement('button', {
        key: 'send',
        type: 'button',
        className: 'dsh-rt-editor-send',
        title: t('action.sendFromHereHint'),
        disabled: busy || pausing || draft.trim().length === 0,
        onClick: submitEdit,
      }, t('action.send')),
    ]),
  ]) : null

  const preview = !editing && !viewingLatest && versions[currentIndex]
    ? createElement('div', { key: 'preview', className: 'dsh-rt-version-preview', role: 'note' }, versions[currentIndex].text)
    : null

  const status = [
    pausing ? createElement('div', { key: 'pausing', className: 'dsh-rt-pause-note', role: 'status' }, t('action.recallPausing')) : null,
    pauseNotice !== null ? createElement('div', { key: 'pause', className: 'dsh-rt-pause-note', role: 'status' }, pauseNotice) : null,
    refillNotice !== null ? createElement('div', { key: 'refill', className: 'dsh-rt-refill-note', role: 'status' }, refillNotice) : null,
  ]

  const failureRow = failure === null ? null : createElement('div', { key: 'failure', className: 'dsh-rt-error', role: 'status' }, [
    createElement('span', { key: 'text', className: 'dsh-rt-error-text' }, failure),
    reopenBlocked ? createElement('div', { key: 'fallback', className: 'dsh-rt-error-fallback' }, [
      createElement('span', { key: 'why', className: 'dsh-rt-error-why' }, t('action.reopenBlocked')),
      createElement('button', {
        key: 'send',
        type: 'button',
        className: 'dsh-rt-editor-send dsh-rt-fallback-send',
        title: t('action.sendOnlyThisHint'),
        disabled: busy || pausing || draft.trim().length === 0,
        onClick: () => run('editAndResend', { text: draft, roundOnly: true }),
      }, t('action.sendOnlyThis')),
    ]) : null,
  ])

  // Legacy messages carry no `messageId`, so the core action row never offers the
  // `conversation.chat.user-actions` slot for them. Draw the same pencil / version
  // ring / trash cluster in our own row so the controls exist for every message.
  const legacyOngoing = editing || ui?.confirm === 'delete'
  const legacyStrip = messageId ? null : createElement('span', { key: 'legacy', className: 'dsh-rt-strip' }, [
    iconAction('edit', pencilGlyph(), t('action.editAria'), openEditor, false, legacyOngoing),
    versions.length > 1 ? createElement('span', { key: 'ring', className: 'dsh-rt-ring' }, [
      createElement('button', {
        key: 'prev',
        type: 'button',
        className: 'dsh-rt-ring-btn',
        title: t('ring.prev'),
        'aria-label': t('ring.prev'),
        disabled: currentIndex <= 0,
        onClick: () => patchUi({ versionIndex: Math.max(0, currentIndex - 1) }),
      }, '‹'),
      createElement('span', {
        key: 'count',
        className: 'dsh-rt-ring-count',
        title: t('ring.label', { current: currentIndex + 1, total: versions.length }),
        'aria-label': t('ring.label', { current: currentIndex + 1, total: versions.length }),
      }, `${currentIndex + 1}/${versions.length}`),
      createElement('button', {
        key: 'next',
        type: 'button',
        className: 'dsh-rt-ring-btn',
        title: t('ring.next'),
        'aria-label': t('ring.next'),
        disabled: currentIndex >= lastIndex,
        onClick: () => patchUi({ versionIndex: currentIndex + 1 >= lastIndex ? null : currentIndex + 1 }),
      }, '›'),
    ]) : null,
    iconAction('delete', trashGlyph(), t('action.deleteAria'), () => patchUi({ confirm: 'delete' }), false, legacyOngoing),
  ])

  const children = [
    legacyStrip,
    bubbleHideCss === null ? null : createElement('style', {
      key: 'bubble-hide',
      id: `dsh-rt-bubble-hide-${seq}`,
      dangerouslySetInnerHTML: { __html: bubbleHideCss },
    }),
    editor,
    preview,
    ...status,
    failureRow,
  ].filter((child) => child !== null)

  if (children.length === 0) return null
  return createElement('div', { className: 'dsh-rt-user-row', ref: rowRef }, children)
}



/**
 * dsh-simple-chat-edit: a PURE hide-injection node. It renders nothing visible —
 * no notice row, no "Restore display" / "True restore" buttons, no dismiss. Its
 * only job is to inject the CSS that hides the shadowed rows, so an edit/recall
 * reads as if the conversation truly started from the fork point (transparent
 * fork). The visible marker UI of upstream dsh-retrace is intentionally gone.
 */
function RecallMarkerRow({ node, useChat }) {
  const { op, legacy, compact } = node.data
  // Rules of Hooks: every hook runs UNCONDITIONALLY, before any early return.
  const hidePlan = useMarkerHidePlan(useChat)
  // Compaction checkpoints render nothing here: their only role is feeding
  // useShadowed so compacted messages lose their edit/recall entries.
  if (compact) return null
  const plan = hidePlan.planFor(node.key)
  // 40% 遮蔽比例判定只对自动收起生效 —— 用户显式删除/编辑/重新生成时，遮蔽即意图。
  const degradeAllowed = op === 'fold'
  const hiddenKeys = legacy ? null
    : ((plan?.degraded === true && degradeAllowed) ? null : (plan?.keys ?? null))
  // 被取消(marker 取消标记)⇒ 不再注入隐藏规则。
  const cancelled = plan?.cancelled === true
  const liveHiddenKeys = cancelled ? null : hiddenKeys
  if (liveHiddenKeys === null || liveHiddenKeys.length === 0) return null
  const css = liveHiddenKeys.map((key) => {
    const k = JSON.stringify(key)
    return `[data-chat-anchor-key=${k}],[data-chat-flow-key=${k}],[data-chat-node-key=${k}],[data-chat-anchor-key^=${JSON.stringify('[' + k)}],[data-chat-group-key*=${k}]{display:none!important}`
  }).join('') + '[data-dsh-rt-hidden]{display:none!important}'
  return createElement('style', {
    id: `dsh-rt-marker-hide-${node.key}`,
    dangerouslySetInnerHTML: { __html: css },
  })
}

/** Plugin page (Plugins → dsh-simple-chat-edit): the three live preference toggles. */
function OptionsRow({ t }) {
  const config = useConfig()
  const toggle = (key) => (event) => setConfig({ [key]: event.target.checked })
  const optionRow = (key, labelKey, descKey) => createElement('label', { key, className: 'dsh-rt-option' }, [
    createElement('input', { type: 'checkbox', checked: config[key], onChange: toggle(key) }),
    createElement('span', { className: 'dsh-rt-option-text' }, [
      createElement('span', { className: 'dsh-rt-option-label' }, t(labelKey)),
      createElement('span', { className: 'dsh-rt-option-desc' }, t(descKey)),
    ]),
  ])
  // Rendered on the plugin's own page (Plugins → this plugin), which already
  // shows the title and description, so the group heading is not repeated.
  return createElement('div', { className: 'dsh-rt-options' }, [
    // dsh-simple-chat-edit: "stop on edit" — when on (default), submitting an
    // edit pauses the in-flight turn first (fail-soft) before re-sending.
    optionRow('stopOnEdit', 'options.stopOnEdit', 'options.stopOnEditDesc'),
    // `editFromScratch` 开关已撤除 —— 编辑的主语义恒为「从这条
    //   重开」，「仅改文本（保留后续）」是重开被守卫拒绝后才出现的兜底动作，不是偏好设置。
    //   照 `hideShadowed` 的既有处理方式：CONFIG_DEFAULTS 字段保留、pre-v3 迁移逻辑不动、
    //   判定不读该字段（编辑器主按钮只发 `text`，降级发送才带 `roundOnly: true`）。
    // `hideShadowed` 开关已撤除 —— 删除/编辑/重新生成恒隐藏，
  //   不再是可配置项，故不在此渲染 optionRow。
    optionRow('versioning', 'options.versioning', 'options.versioningDesc'),
    optionRow('git', 'options.git', 'options.gitDesc')
  ])
}

// Styles (STYLE_ID/CSS): ./client-css.js (split out for the published per-file
// byte limit; imported at the top).

const JUMP_PAGE_BUDGET = 24

/**
 * Switch to a conversation view tab programmatically.
 *
 * The official API offers no setView to third-party views: `actions` is only
 * injected to entries that declare a `store`, and the chat store is private to
 * ui-conversation — so `actions?.setView?.(...)` silently no-ops for plugins
 * (0.4.2 relied on it; verified against the renderer source). The
 * only programmatic path is clicking the tab-bar button — the same path a user
 * click takes. Tab buttons render in registration order (priority, then
 * order): chat=0, trajectory=10, retrace=20. A view with an
 * earlier order would shift the indices; verified on the real harness before
 * relying on the positions.
 */
function switchToViewTab(viewId) {
  const ORDER = { chat: 0, trajectory: 1, retrace: 2 }
  const index = ORDER[viewId]
  if (index === undefined) {
    console.warn(`[dsh-simple-chat-edit] no tab order registered for "${viewId}"`)
    return
  }
  // Only VISIBLE tablists count — hidden tabbars (settings etc.) must not
  // shift the index (0.4.x review: a document-wide query could click the
  // wrong control). The conversation view's tab bar is the visible one.
  const buttons = [...document.querySelectorAll('[role="tablist"]')]
    .filter((tablist) => tablist.getBoundingClientRect().width > 0)
    .flatMap((tablist) => [...tablist.querySelectorAll('[role="tab"]')])
  const button = buttons[index]
  if (!button) {
    console.warn(`[dsh-simple-chat-edit] tab "${viewId}" (index ${index}) not found in the conversation tab bar`)
    return
  }
  button.click()
}

/** Count chat nodes regardless of store shape (Map or iterator-only). */
function nodeCountOf(nodes) {
  if (!nodes) return 0
  if (typeof nodes.size === 'number') return nodes.size
  return [...nodes.values()].length
}

/** rAF poll for an element that appears after a view switch + render pass. */
function waitForElement(selector, frames) {
  return new Promise((resolve) => {
    let remaining = frames
    const probe = () => {
      const el = document.querySelector(selector)
      if (el !== null) return resolve(el)
      if (remaining-- <= 0) return resolve(null)
      requestAnimationFrame(probe)
    }
    requestAnimationFrame(probe)
  })
}

/** One-shot highlight for the jumped-to row (removes itself). */
function flashKey(key) {
  const id = `dsh-rt-jump-${key.replace(/[^a-z0-9]/gi, '-')}`
  if (document.querySelector(`style[data-plugin-css="${id}"]`)) return
  const tag = document.createElement('style')
  tag.dataset.pluginCss = id
  tag.textContent = `[data-chat-anchor-key=${JSON.stringify(key)}],[data-chat-flow-key=${JSON.stringify(key)}],[data-chat-node-key=${JSON.stringify(key)}],[data-chat-anchor-key^=${JSON.stringify('[' + JSON.stringify(key))}]{animation:dsh-rt-flash 1.6s ease-out 2}@keyframes dsh-rt-flash{0%,100%{background:transparent}30%,70%{background:var(--dsw-alias-state-business-primary)}55%{background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 30%,transparent)}}`
  document.head.appendChild(tag)
  setTimeout(() => tag.remove(), 3400)
}

/**
 * The chat-node key whose anchor is `seq` (or null). `nodes` is the host chat
 * snapshot's node Map (`useChat((s) => s.nodes)`) — the only sanctioned source
 * for the `data-chat-anchor-key` mapping.
 */
function keyOfSeqIn(nodes, seq) {
  if (!nodes || typeof nodes.values !== 'function') return null
  for (const node of nodes.values()) {
    if (node && typeof node.anchorSeq === 'number' && node.anchorSeq === seq) return node.key
  }
  return null
}

/**
 * Resolve the chat anchor key for `seq`, paging the session window as needed.
 *
 * Node access is INJECTED (`readNodes`) because the node list lives in the
 * host's `useChat` snapshot and `useChat` is a React hook: it cannot be called
 * from this plain async function, and the client Session controller's
 * `getSnapshot()` carries no chat nodes at all (verified against
 * `@deepseek-ai/dsh-api-session-controller`: `lib/types/client/sessions/
 * session.js` returns `{sessionId, queue, running, hasMore, …}` with no
 * `chat`/`nodes`). The previous code walked `getSnapshot()` -> `.chat` ->
 * `.nodes` on that snapshot (neither member exists), so every jump silently
 * no-opped.
 *
 * Paging uses the host's official jump loader `store.loadThrough(seq)`
 * ("Jump loader: page backwards until the window covers seq", session.js)
 * when present, falling back to one-page `store.loadOlder()`.
 *
 * Deliberately free of React/DOM so the resolution logic is unit-testable.
 *
 * @returns {Promise<{key: string|null, reason: string, pages: number}>}
 */
async function resolveAnchorKey({ anchorSeq, store, readNodes, budget = 24, settle }) {
  if (typeof anchorSeq !== 'number') return { key: null, reason: 'bad-seq', pages: 0 }
  if (typeof readNodes !== 'function') return { key: null, reason: 'no-node-source', pages: 0 }
  const nodesOf = () => {
    try {
      return readNodes() ?? null
    } catch {
      return null
    }
  }
  let key = keyOfSeqIn(nodesOf(), anchorSeq)
  if (key !== null) return { key, reason: 'already-loaded', pages: 0 }
  const canThrough = typeof store?.loadThrough === 'function'
  const canOlder = typeof store?.loadOlder === 'function'
  if (!canThrough && !canOlder) return { key: null, reason: 'no-load-api', pages: 0 }
  let pages = 0
  if (canThrough) {
    // A loader that throws must still reach the diagnosable path, never an
    // unhandled rejection out of jumpToAnchor.
    try {
      await store.loadThrough(anchorSeq)
    } catch {
      return { key: null, reason: 'load-failed', pages }
    }
    pages += 1
    if (typeof settle === 'function') await settle()
    key = keyOfSeqIn(nodesOf(), anchorSeq)
    if (key !== null) return { key, reason: 'load-through', pages }
  }
  // One-page fallback for hosts without the jump loader; bounded by `budget`.
  while (key === null && canOlder && pages < budget && store.hasMore !== false) {
    const before = nodeCountOf(nodesOf())
    try {
      await store.loadOlder()
    } catch {
      return { key: null, reason: 'load-failed', pages }
    }
    pages += 1
    if (typeof settle === 'function') await settle()
    if (nodeCountOf(nodesOf()) === before) break // empty page: stop, do not spin
    key = keyOfSeqIn(nodesOf(), anchorSeq)
  }
  return key === null
    ? { key: null, reason: 'seq-not-in-window', pages }
    : { key, reason: 'paged', pages }
}

/**
 * A jump that cannot complete must NOT be silent: emit one structured renderer
 * warning plus one host-log line through the existing `clientReport` channel
 * (the client half's only route into the host log — `lib/http.js` prints
 * `source` verbatim). Diagnostics never throw into the click path.
 */
function reportJumpUnavailable(reason, detail = {}) {
  const context = `reason=${reason} seq=${String(detail.anchorSeq)} pages=${Number(detail.pages) || 0}`
    + ` nodeSource=${detail.hasNodeSource === false ? 'missing' : 'present'}`
    + (detail.key ? ` key=${detail.key}` : '')
  console.warn(`[dsh-simple-chat-edit] jump to anchor unavailable (${context})`)
  try {
    const sent = callOp('clientReport', { id: name, source: `jump-unavailable:${reason}` })
    if (sent && typeof sent.catch === 'function') sent.catch(() => { /* log only */ })
  } catch { /* diagnostics must never break the click path */ }
}

/**
 * 会话标识写入 / 批量 pin 的失败要**显式报出来**（发布前审计 §B）。
 *
 * 静默吞错是这一族问题（"冷列表里既没会话标识也没名字"）的共同形态：用户看到的是
 * "什么都没发生"，宿主日志里也是 0 命中，无法定位。
 *
 * 两条出口都走：① 渲染器 `console.warn`（人当场可见）；② `clientReport`
 * （客户端侧进入宿主日志的唯一通道，`lib/http.js` 原样打印 `source`）。
 * 诊断只记录，不抛回调用路径。
 */
function reportBadgeFailure(op, detail) {
  const message = detail instanceof Error ? detail.message : String(detail ?? 'unknown')
  console.warn(`[dsh-simple-chat-edit] ${op} failed: ${message}`)
  try {
    const sent = callOp('clientReport', { id: name, source: `${op}-failed: ${message}`.slice(0, 200) })
    if (sent && typeof sent.catch === 'function') sent.catch(() => { /* log only */ })
  } catch { /* diagnostics must never break the caller */ }
}


/**
 * 冷启动批量 pin 会话标识标题（发布前审计 §B ①）。
 *
 * 为何由客户端发起：宿主启动时的 `bootPin(0)` 只覆盖"启动那一刻已驻留"的会话
 * （20×30s 窗口）；窗口过后才驻留 / 当时未驻留的会话再没有机会 —— 用户看到的
 * 是"列表里没有会话标识、名字也没有"。客户端在插件装载时补一次请求（幂等：宿主对
 * 已含会话标识的会话直接跳过）。
 *
 * 失败处理：不静默 —— 每次失败都 reportBadgeFailure，并退避重试（宿主路由可能
 * 还没就绪）；重试耗尽后留最后一条报告，不再继续。
 *
 * @returns {() => void} 取消挂起的重试（插件卸载时调用）
 */
// public build: batch title-write bootstrap removed
/**
 * Shared jump (checkpoint view): resolve the anchor key FIRST, then
 * switch to the chat tab and scroll the rendered row into view.
 *
 * ORDER IS LOAD-BEARING: `readNodes` is the CALLING view's `useChat` ref, and
 * the host renders one conversation view at a time
 * (`renderSlot('conversation.view', …, { only: active.id })`), so a tab switch
 * UNMOUNTS this view and freezes that ref. Resolving first keeps the `useChat`
 * subscription alive while the store pages the window; paging itself is
 * session-level (`store`) and does not need the chat view mounted. Resolving
 * after the switch only ever worked when the target was already loaded — the
 * paging path (`loadThrough`) always saw the frozen map.
 *
 * Failure semantics — TWO different cases, NOT one rule:
 *  - key UNRESOLVED (`no-node-source` / `no-load-api` / `load-failed` /
 *    `seq-not-in-window`): we never switched tabs, so the user STAYS on the
 *    current view. Switching would unmount it without being able to show the
 *    target — the only effect would be losing context.
 *  - key RESOLVED but the row did not render within the frame budget
 *    (`row-not-rendered`): the tab HAS been switched, so the user is ALREADY on
 *    the chat view; only the scroll/highlight is missing. We report it and stay
 *    there: the target is in the loaded window, and the plugin has no reliable
 *    programmatic way back (see `switchToViewTab`), so switching back would
 *    just hide the loaded target.
 *
 * `readNodes` is supplied by the calling view component from its `useChat`
 * standard prop — a React hook cannot be called here.
 */
async function jumpToAnchor(store, anchorSeq, readNodes) {
  const { key, reason, pages } = await resolveAnchorKey({
    anchorSeq,
    store,
    readNodes,
    budget: JUMP_PAGE_BUDGET,
    // Let the node source re-render (React commit) before reading it again.
    settle: () => new Promise((resolve) => { setTimeout(resolve, 60) }),
  })
  if (key === null) {
    reportJumpUnavailable(reason, {
      anchorSeq,
      pages,
      hasNodeSource: typeof readNodes === 'function',
    })
    return
  }
  // Key known: switch to the chat view (this unmounts the calling view), then
  // poll for its rendered row.
  switchToViewTab('chat')
  const el = await waitForElement(`[data-chat-anchor-key=${JSON.stringify(key)}],[data-chat-flow-key=${JSON.stringify(key)}],[data-chat-node-key=${JSON.stringify(key)}],[data-chat-anchor-key^=${JSON.stringify('[' + JSON.stringify(key))}]`, 90)
  if (el === null) {
    // The tab was already switched (above): the user is on the chat view, only
    // the scroll/highlight is missing. Report it — do not pretend the jump
    // stayed on the original view.
    reportJumpUnavailable('row-not-rendered', { anchorSeq, pages, key })
    return
  }
  el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  flashKey(key)
}

/**
 * Bound a windowed list to the available height.
 *
 * The conversation view area is a flex chain whose middle (`viewArea`,
 * `flex:1 0 auto; min-height:auto`) grows to CONTENT — a virtualized list's
 * tall spacer (N × rowHeight) inflates the whole view to the full list height,
 * so the list never scrolls and the window slice never moves (verified on the
 * real harness the official trajectory view avoids this because
 * its virtualized content contributes no tall spacer). Measuring the list
 * height against the viewport and setting it explicitly caps the spacer's
 * contribution — the view then collapses back to the bounded height.
 */
function bindListHeight(listEl) {
  if (!listEl) return () => {}
  const measure = () => {
    const top = listEl.getBoundingClientRect().top
    const height = Math.max(120, window.innerHeight - top - 16)
    if (Math.abs(listEl.clientHeight - height) > 4) {
      // The list is a flex item (flex:1 → flex-basis:0%); a plain height is
      // ignored by the flex layout, so pin it with flex:none.
      listEl.style.flex = 'none'
      listEl.style.height = `${height}px`
    }
  }
  measure()
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
  ro?.observe(document.body)
  window.addEventListener('resize', measure)
  return () => {
    ro?.disconnect()
    window.removeEventListener('resize', measure)
  }
}

function ensureStyle() {
  if (typeof document === 'undefined') return () => {}
  if (document.querySelector(`style[data-plugin-css="${STYLE_ID}"]`)) return () => {}
  const tag = document.createElement('style')
  tag.dataset.plugin = 'dsh-simple-chat-edit'
  tag.dataset.pluginCss = STYLE_ID
  tag.textContent = CSS
  document.head.appendChild(tag)
  return () => {
    tag.remove()
  }
}

// ---------------------------------------------------------------------------
// P1 — Version timeline (header action + floating panel)
// ---------------------------------------------------------------------------
// Data sources, per : the live `session/projection` push frames
// arrive through the `useProjection` standard kit when present (zero polling);
// the HTTP `/versions` route is the fallback (opened on demand + manual
// refresh). Detail reads are lazy `GET /event`; rollback runs
// `POST /rollback/preview` → confirm → `POST /rollback`; the git banner uses
// `GET /git/status` and `POST /git/init`. The list window is a zero-dependency
// fixed-row virtualizer (uniform rows) — @tanstack/react-virtual was evaluated
// but bundling it (~15 KiB) for a list this size is not worth it.

const KIND_ICONS = {
  preimage: '\u29C9', recall: '↩', delete: '✕', edit: '✎', regenerate: '↻', restore: '⟲', compaction: '▤', replace: '⇄' }
/** Every kind `classifyBoundaryKind` can emit (lib/version-index.js). */
const BOUNDARY_KINDS = new Set(['recall', 'delete', 'edit', 'regenerate', 'restore', 'compaction', 'replace'])

function kindLabel(kind, t) {
  return t(`timeline.kind.${kind}`) || kind
}

/**
 * One plain-language line explaining why a boundary happened and what it did —
 * the row's self-description when the record carries no marker text. Falls back
 * to `replace` for any unexpected kind so the row never shows a bare i18n key.
 */
function whyLabel(kind, t) {
  return t(`timeline.why.${BOUNDARY_KINDS.has(kind) ? kind : 'replace'}`)
}

function timeLabel(ms) {
  const date = new Date(ms)
  return `${date.getMonth() + 1}-${date.getDate()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

function timelineGet(path) {
  return fetch(`${ROUTE_BASE}${path}`, { headers: retraceConfigHeaders() }).then((res) => {
    if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`)
    return res.json()
  })
}

/** Format the artifact-count badge. Returns null when `what.artifacts` is absent
 * (the line must then NOT render at all — never `0/0/0`). */
/** Whether a digest carries an artifact line at all (missing ⇒ never 0/0/0). */
function hasArtifacts(artifacts) {
  return artifacts !== undefined && artifacts !== null && typeof artifacts === 'object'
}

function artifactsLabel(artifacts, t) {
  if (!hasArtifacts(artifacts)) return null
  return t('timeline.files', {
    created: artifacts.created ?? 0,
    modified: artifacts.modified ?? 0,
    deleted: artifacts.deleted ?? 0,
  })
}

/** 用户视角的角色措辞（行里用；旧的 `what.role.*` 保留给别处与既有用例）。 */
/** 轮次（人读）：只认 ≥1 的整数；0/缺失都返回 null。 */
function roundOf(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

const ROLE2_LABEL_KEYS = { user: 'what.role2.user', assistant: 'what.role2.assistant', tool: 'what.role2.tool' }
function roleLabel2(role, t) {
  return t(ROLE2_LABEL_KEYS[role] ?? 'what.role2.unknown')
}


/**
 * The boundary digests ("what did this boundary change") + optional LLM
 * summaries. They are NOT in the projection wire: `what` lives in the plugin's
 * OWN artifact, so the client fetches it once per view open and merges by
 * boundarySeq (`GET /summaries` — a pure read, no LLM call ever happens here).
 * A missing/failed read degrades to `null` (rows fall back to the plain counts).
 */
function fetchBoundaryDigests(sessionId) {
  return timelineGet(`/summaries?sessionId=${encodeURIComponent(sessionId)}`)
    .then((body) => (body && body.ok === true && body.value ? body.value : null))
    .catch(() => null)
}

/** boundarySeq → digest record Map (empty Map when the read returned nothing). */
function indexDigests(value) {
  const records = Array.isArray(value?.records) ? value.records : []
  return new Map(records.map((record) => [record.boundarySeq, record]))
}

/**
 * Normalize the server outline forest (`value.tree`, lib/boundary-tree.js) into a
 * Map. The server already decided nesting with EXACT set membership; the client
 * only follows `parent`/`children` links and never infers from numeric ranges.
 * `null` when the field is absent (old artifacts) ⇒ the caller renders flat.
 */
function indexTree(value) {
  const raw = value?.tree
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const map = new Map()
  for (const [key, node] of Object.entries(raw)) {
    const seq = Number(key)
    if (!Number.isSafeInteger(seq) || node === null || typeof node !== 'object') continue
    map.set(seq, {
      parent: Number.isSafeInteger(node.parent) ? node.parent : null,
      children: Array.isArray(node.children) ? node.children.filter((child) => Number.isSafeInteger(child)) : [],
      discardedCount: Number.isSafeInteger(node.discardedCount) ? node.discardedCount : null,
    })
  }
  return map.size > 0 ? map : null
}

/** Nesting levels that get their own colour (L1..L3); deeper folds to a hint. */
const TREE_MAX_LEVEL = 3

/**
 * How many levels a node has been granted (deep-level fix).
 *
 * The tree stops at `TREE_MAX_LEVEL` levels; a node below the cap shows a
 * clickable 「还有 N 层」 entry instead of a dead end. `true` is the legacy
 * "opened one level" value (rows already used a boolean Map).
 */
function budgetOf(value, fallback = 0) {
  if (value === true) return 1
  if (value === false) return 0
  if (Number.isInteger(value)) return value > 0 ? value : 0
  return fallback
}

/**
 * Compact row height: exactly TWO text lines (动作·时间·计数 + 一条内容行).
 * Must stay in sync with the three row heights in the stylesheet
 * (`.dsh-rt-version` / `.dsh-rt-tree-toggle` / `.dsh-rt-fallback`).
 */
const ROW_H = 60
/** One extra detail line revealed by the row-level › entry. */
const DETAIL_H = 18
/**
 * Content lines shown WITHOUT expanding (reading order): ② 现在这条
 * and ③ 原来的内容. Both must be readable in the compact row — an entry whose
 * anchor is hidden behind a click is exactly what the reader complained about.
 * Everything past these goes into the expandable detail block.
 */
const SHOWN_CONTENT_LINES = 2

/** One indent step per granted depth level (user decision the step
 * follows how deep the user has opened, it does NOT stop at the 3rd level —
 * a deep chain must not look flat again). */
const INDENT_PX = 14
/** Sanity cap only (a 9-level chain = 126px); effectively "no cap" in practice. */
const INDENT_MAX_LEVEL = 12
/**
 * 给悬浮收起条用的视口高度估计（与虚拟窗口里那处 `scrollTop + 640` 同值：那个
 * 640 被渲染卡死的回归用例钉在源码里，这里不重复引用它，只保持同一个量级）。
 * 只影响"展开层是否横跨视口"的判定，不参与任何行高/offsets。
 */
const LIST_VIEWPORT_H = 640

/**
 * Left padding of one row: `已放开深度 × 14px`.
 * NOTE: indentation is DEPTH, colour is CLASS — they are deliberately separate
 * (`levelClassOf` keeps three colours so a deep chain does not turn into a
 * rainbow).
 */
/** 纯文本层级引导符：每级一个 `│ `（可复制、可读屏）。 */
/** The plain-text guide of one level: `│ ` (copy-paste keeps the hierarchy). */
function indentGuide(level) {
  const depth = Number.isFinite(level) && level > 0 ? Math.floor(level) : 0
  return '\u2502 '.repeat(Math.min(depth, INDENT_MAX_LEVEL))
}

/**
 * One guide per OPENED level: `│ ` glyphs, each with its own level colour class.
 * CSS draws each of them as a thin coloured bar, so "who is under whom" no longer
 * depends on measuring 14px (user feedback 14px 被图标和文字淹没).
 * Colours still stop at three levels (`TREE_MAX_LEVEL`); the bars do not.
 */
function guideSpans(level) {
  const depth = Number.isFinite(level) && level > 0 ? Math.floor(level) : 0
  const spans = []
  for (let step = 1; step <= Math.min(depth, INDENT_MAX_LEVEL); step += 1) {
    spans.push(createElement('span', {
      key: `guide-${step}`,
      className: `dsh-rt-indent-guide dsh-rt-indent-guide-${Math.min(step, TREE_MAX_LEVEL)}`,
    }, indentGuide(1)))
  }
  return spans
}

function indentOf(level) {
  const depth = Number.isFinite(level) && level > 0 ? Math.floor(level) : 0
  return `${Math.min(depth, INDENT_MAX_LEVEL) * INDENT_PX}px`
}

/**
 * The colour class of one row: L1/L2/L3 keep their own colour and everything
 * deeper REUSES L3 (`TREE_MAX_LEVEL` is a colour cap, not an indent cap).
 */
function levelClassOf(level) {
  const depth = Number.isFinite(level) && level >= 1 ? Math.floor(level) : 0
  return depth === 0 ? '' : ` dsh-rt-level-${Math.min(depth, TREE_MAX_LEVEL)}`
}

/**
 * THE height of one display row — the ONLY place a row height is decided.
 *
 * Every `kind` has an explicit finite budget and an unknown kind falls back to
 * `ROW_H`, so no future row kind can ever produce `undefined`/`NaN` here.
 * white-screen regression: a non-finite height made the prefix-sum
 * offsets NaN and the window search inconsistent; the row model and the row
 * renderer now BOTH call this function, so they cannot drift apart either.
 *
 * The compact row reserves one line per shown content line (② / ③) and one more
 * per detail line while the row is open, so nothing is ever clipped.
 *
 * @param {{kind?:string, detailOpen?:boolean, detailCount?:number, contentCount?:number}} row
 * @returns {number} a finite pixel height
 */
function rowHeightOf(row) {
  if (row?.kind === 'row') {
    const content = Number.isFinite(row.contentCount) && row.contentCount > 0 ? Math.floor(row.contentCount) : 1
    const shown = Math.min(SHOWN_CONTENT_LINES, content)
    const base = ROW_H + Math.max(0, shown - 1) * DETAIL_H
    if (row.detailOpen !== true) return base
    // 展开区拆分的优先来源：行模型与行渲染器**同一实现**（detailSplitOf）。
    // 全文滚动框（boxH）替换掉“截断引文（old/more）”那些行 ⇒ 高度另计。
    if (Number.isFinite(row.detailKept) || Number.isFinite(row.detailBoxH)) {
      const kept = Number.isFinite(row.detailKept) && row.detailKept > 0 ? Math.floor(row.detailKept) : 0
      const box = Number.isFinite(row.detailBoxH) && row.detailBoxH > 0 ? Math.floor(row.detailBoxH) : 0
      return base + kept * DETAIL_H + box
    }
    const detail = Number.isFinite(row.detailCount) && row.detailCount > 0 ? Math.floor(row.detailCount) : 0
    return base + detail * DETAIL_H
  }
  // collapsed / expanded / depth / fallback / unknown → exactly one compact row.
  return ROW_H
}

// ── 展开态全文（GET /boundaryFull，见 lib/versioning.js → boundaryFullText）──
/** 展开滚动框的高度上限（px）：超过它就在框内滚动，不再撑高行。 */
const DETAIL_MAX_H = 288
/** 框内一行的粗略宽度（字符）：行数估算与框高共用这一个实现。 */
const FULL_TEXT_COLS = 90
/** 行内长行的截断宽度（原 VersionRow 内私有 CLIP，上移为模块级 ⇒ 行模型与渲染器共用一份实现，“预留高度与内容不一致”那类事故的根治）。 */
const CLIP = 120
function clippedLine(line) {
  if (!line) return line
  let changed = false
  const out = { ...line }
  if (typeof out.text === 'string' && out.text.length > CLIP) {
    out.text = `${out.text.slice(0, CLIP)}…`
    changed = true
  }
  if (out.entry && typeof out.entry.excerpt === 'string' && out.entry.excerpt.length > CLIP) {
    out.entry = { ...out.entry, excerpt: `${out.entry.excerpt.slice(0, CLIP)}…` }
    changed = true
  }
  return changed ? out : line
}

/** 一份全文载荷是否可用（滚动框有内容才谈得上框）。 */
function useFullText(full) {
  return full !== null && full !== undefined && Array.isArray(full.replaced) && full.replaced.length > 0
}

/** 滚动框的估算高度（px）：按文本量与硬换行推行数，封顶 DETAIL_MAX_H（超出 = 框内滚动）。 */
function fullDetailHeightOf(full) {
  if (!useFullText(full)) return null
  let h = 0
  for (const entry of full.replaced) {
    const text = typeof entry.text === 'string' ? entry.text : ''
    const hard = text.split('\n').length
    const wrapped = Math.max(0, text.length - hard * FULL_TEXT_COLS)
    h += Math.max(1, hard + Math.ceil(wrapped / FULL_TEXT_COLS)) * DETAIL_H
  }
  return Math.min(h, DETAIL_MAX_H)
}

/**
 * 展开区拆分的**唯一来源**：行模型（buildDisplayRows）与行渲染器（VersionRow）都调它，
 * 预留高度与实际渲染不可能再各说各话（「60px 裁掉内容」事故的教训）。
 * 全文已加载（boxH≠null）时，“被截断的引文行”（old/more，含其 full: 克隆）
 * 整体换成一个滚动框。
 * @param {object[]} contentLines - whatLineList 的完整行列表
 * @param {object|null} full - boundaryFull 载荷（未加载传 null）
 * @returns {{kept:number, boxH:number|null}}
 */
function detailSplitOf(contentLines, full) {
  const boxH = useFullText(full) ? fullDetailHeightOf(full) : null
  const keep = (line) => boxH === null || (line.kind !== 'old' && line.kind !== 'more')
  const compact = contentLines.slice(0, SHOWN_CONTENT_LINES)
  const rest = contentLines.slice(SHOWN_CONTENT_LINES)
  const clones = compact.filter((line) => clippedLine(line) !== line)
  const kept = rest.filter(keep).length + clones.filter(keep).length
  return { kept, boxH }
}

/**
 * Build the outline display list from the ordered boundary records plus the
 * server forest. Rows are `{kind: 'row'|'fallback'|'collapsed'|'depth', …}`.
 *
 * - `tree === null` ⇒ every row is a level-0 current-path row (flat).
 * - A node with children collapses to `还有 N 次改动`; expanding shows ONE level.
 *   Level > 3 folds to a `还有 N 层` hint.
 * - Nested rows never render 「延续」 (those paths have no continuation).
 * - R20: a QUIET change (`digest.quiet === true`, the server's explicit marker)
 *   takes NO main-timeline row at all. It still keeps the outline skeleton
 *   (children stay reachable through the collapsed hint) because dropping the
 *   node would break the tree (server tree is byte-identical to the baseline
 *   only when the quiet scaffolding row exists). The quiet changes themselves
 *   are listed in the bottom collapsed 「简单改动」 block.
 * - A boundary with no digest content renders as a plain-text `fallback` row
 *   (never blank): `quiet === true` is not the same as "no what".
 * Nesting is NEVER inferred by the client (no numeric ranges) — only the
 * server's `parent`/`children` links are followed.
 */
function buildDisplayRows({ versions, digests, tree, expanded, detailOpen = null, t = null, collapseQuiet = true, fullOf = null }) {
  const list = Array.isArray(versions) ? versions : []
  // `t` is only used to detect the artifact line; a key-echo fallback keeps the
  // row model callable from tests (the LINE COUNT is translation-independent).
  const tr = typeof t === 'function' ? t : (key) => key
  const digestOf = (seq) => (digests instanceof Map ? digests.get(seq) : undefined)
  // R20: quiet = the server's EXPLICIT structural marker (`quiet:true`): the four
  // summary gates all failed AND the artifact counts are a definite 0/0/0. A
  // missing digest is NOT quiet (it is an unreadable/old boundary and must stay
  // visible as a plain-text row).
  const isQuiet = (seq) => digestOf(seq)?.quiet === true
  const nodeOf = (seq) => (tree instanceof Map ? tree.get(seq) : undefined)
  const childrenOf = (seq) => nodeOf(seq)?.children ?? []
  const isNested = (seq) => { const node = nodeOf(seq); return node !== undefined && node.parent !== null }
  const depthBelow = (seq, seen = new Set()) => {
    if (seen.has(seq)) return 0
    seen.add(seq)
    const kids = childrenOf(seq)
    return kids.length === 0 ? 0 : 1 + Math.max(...kids.map((kid) => depthBelow(kid, seen)))
  }
  const descendants = (seq, seen = new Set()) => {
    if (seen.has(seq)) return 0
    seen.add(seq)
    return childrenOf(seq).reduce((sum, kid) => sum + 1 + descendants(kid, seen), 0)
  }
  // 防御(与上面 flatten 同因):只有当**父边界已加载**时才挂到父下;父链缺环(分页/
  // 过滤/宿主替换)⇒ 该节点自己当根:不让"祖先不在本页"把整棵子树吞掉。
  const anchoredToLoadedParent = (seq, seen = new Set()) => {
    const node = nodeOf(seq)
    if (node === undefined || node.parent === null) return false
    if (seen.has(seq) || seen.size > 4096) return true // 环/超深:按挂靠处理,由上层兜底
    seen.add(seq)
    if (!bySeq.has(node.parent)) return false // 父边界没加载 ⇒ 不能挂靠
    return true
  }
  // `expanded` values are the per-node DEPTH BUDGET (levels opened below that
  // node; `true` is the legacy one-level form). DEFAULT: COLLAPSED for every node
  // — nothing auto-expands, the user clicks whichever row/chip they want to open
  // (user decision "我们应该是默认收起——使用者点击才展开").
  // An explicit `false` (user collapsed it) and any positive number behave the
  // same way as before; per-node budgets still drive the 「还有 N 层」 entries.
  const grantedOf = (seq) => budgetOf(expanded instanceof Map ? expanded.get(seq) : undefined)
  const isExpanded = (seq) => grantedOf(seq) >= 1
  // A node may show its children when either the base allowance covers this
  // level, or the user has granted this node enough levels (one per click).
  const canOpen = (seq, level) => level < TREE_MAX_LEVEL + grantedOf(seq)
  const bySeq = new Map(list.map((record) => [record.boundarySeq, record]))
  const rows = []
  // EVERY row goes through here ⇒ every row carries a finite `height`.
  const push = (row) => { row.height = rowHeightOf(row); rows.push(row) }
  const emitNode = (seq, level) => {
    const record = bySeq.get(seq)
    if (record === undefined) return
    const kids = childrenOf(seq)
    // P1(2026-11-12 真机反馈「只渲染 4 条」的第二根因):R20 的"简单改动"折叠把
    // **静默档**从主列表里摘掉(真机 66 个读档点里 57 个是 quiet ⇒ 只剩 4 行,而顶部
    // 仍写「已显示 40」)。读档点列表的用途是"逐条挑一个回档",静默档也是**可回的读档点**
    // ⇒ 该列表关闭折叠(collapseQuiet=false),静默档照常成行、可预览/可回;时间线(全量
    // 大纲)仍保留 R20 折叠。
    if (isQuiet(seq) && collapseQuiet) {
      // R20: no main-timeline row. Keep the skeleton so nested content stays
      // reachable (the quiet node is a real node in the server forest).
      if (kids.length > 0) {
        if (!canOpen(seq, level)) {
          push({
            kind: 'depth', seq, level, granted: grantedOf(seq),
            remaining: depthBelow(seq), count: descendants(seq),
            // one click = exactly one more level, even for a node far below the cap
            next: Math.max(grantedOf(seq) + 1, level - TREE_MAX_LEVEL + 1),
          })
        } else if (isExpanded(seq)) {
          // 重复/无意义的输入（安静档）挂在谁下面就要缩进一级，彼此同级也没关系：
          // 子行落在 level + 1（此前是 level ⇒ 与父档对齐、看不出层级）。
          emitCollapseChips(seq, level + 1, kids)
        }
        else push({ kind: 'collapsed', seq, level: level + 1, granted: grantedOf(seq), remaining: depthBelow(seq), count: descendants(seq) })
      }
      return
    }
    const digest = digestOf(seq)
    const fallback = digest === undefined || digest === null || digest.what === undefined || digest.what === null
    // Compact two-line row. The detail block is one click away; its height is
    // reserved from the SAME line list the renderer walks (`whatLineList`), so
    // `overflow:hidden` can never eat content.
    const compactionBoundary = record.kind === 'compaction' || digest?.what?.op === 'compaction'
    const digestLines = fallback
      ? null
      : whatLineList(digest.what, summaryTextOf(digest), {
          suppressContinue: level > 0,
          artifacts: artifactsLabel(digest.what?.artifacts, tr),
          compaction: compactionBoundary,
          now: digest.now ?? record.now ?? null,
          kind: record.kind,
        }).lines
    const contentCount = (fallback || digestLines === null) ? 1 : Math.max(1, digestLines.length)
    const detailCount = fallback ? 0 : Math.max(0, contentCount - SHOWN_CONTENT_LINES)
    const open = detailCount > 0 && detailOpen instanceof Map && detailOpen.get(seq) === true
    // 展开态全文（懒加载；未加载/读取失败 ⇒ null，行保持摘要的截断形态，诚实回落）。
    // 拆分与行渲染器共用同一实现（detailSplitOf），预留高度与渲染结果不会不一致。
    const full = typeof fullOf === 'function' ? fullOf(seq) : null
    const split = open && digestLines !== null && digestLines.length > 0 ? detailSplitOf(digestLines, full) : null
    push({
      kind: fallback ? 'fallback' : 'row',
      record,
      digest,
      level,
      current: !isNested(seq),
      discardedCount: nodeOf(seq)?.discardedCount ?? null,
      // 轮次（人读）：来自摘要/派生记录；取不到就是 null ⇒ 行首整段省略
      turn: roundOf(digest?.turn) ?? roundOf(record.turn),
      // 「现在这条」来自读端（存储/派生记录都补过），没有就是 null
      now: digest?.now ?? record.now ?? null,
      granted: grantedOf(seq),
      contentCount,
      detailCount,
      detailOpen: open,
      detailKept: split === null ? 0 : split.kept,
      detailBoxH: split === null ? null : split.boxH,
    })
    if (kids.length === 0) return
    if (!canOpen(seq, level)) {
      push({
        kind: 'depth', seq, level, granted: grantedOf(seq),
        remaining: depthBelow(seq), count: descendants(seq),
        next: Math.max(grantedOf(seq) + 1, level - TREE_MAX_LEVEL + 1),
      })
      return
    }
    if (!isExpanded(seq)) {
      push({ kind: 'collapsed', seq, level: level + 1, granted: grantedOf(seq), remaining: depthBelow(seq), count: descendants(seq) })
      return
    }
    // 真机反馈：展开后原入口被 children 取代 ⇒ "有展开没收起"。
    // 第三版反馈：收起入口要三处都有 —— **开头 + 末尾**各一枚（悬浮
    // 那枚在视图里，见 `collapseHintOf` / `CollapseHint`），否则用户得滚到底部才收得掉。
    emitCollapseChips(seq, level + 1, kids)
  }
  const emitGroup = (seqs, level) => { for (const seq of seqs) emitNode(seq, level) }
  /**
   * 展开层的两枚收起入口：**开头**（父行之下、子行之上）+ **末尾**（子行之后）。
   * 用户口径：「收起这个按钮应该在开头、展开层内悬浮、尾部都有，
   * 要不必须到底部才能收起」。两枚是同一个动作（`onToggle(seq)`），只是位置不同；
   * 第三处（展开层内悬浮）在视图层，见 `collapseHintOf` / `CollapseHint`。
   */
  const emitCollapseChips = (seq, chipLevel, kids) => {
    const label = hintLabelOf(seq)
    const chip = (position) => push({
      kind: 'expanded', seq, level: chipLevel, granted: grantedOf(seq),
      count: descendants(seq), position, hintLabel: label,
    })
    chip('head')
    emitGroup(kids, chipLevel)
    chip('tail')
  }
  /** 悬浮收起条上写哪一档：优先"第 N 轮"（日志里取得到才有），否则动作名。 */
  const hintLabelOf = (seq) => {
    const turn = roundOf(digestOf(seq)?.turn) ?? roundOf(bySeq.get(seq)?.turn)
    return turn === null ? kindLabel(bySeq.get(seq)?.kind, tr) : tr('timeline.round', { n: turn })
  }
  emitGroup(list.map((record) => record.boundarySeq).filter((seq) => !anchoredToLoadedParent(seq)), 0)
  return rows
}

/**
 * First row index still visible at `scrollTop` (two rows of slack above).
 * Row heights are no longer uniform (an expanded row is taller), so the window
 * is found from the prefix-sum offsets instead of `scrollTop / ROW_H`.
 */
/**
 * 展开层内悬浮收起条的判定（纯函数，不参与行高/offsets）。
 *
 * 用户口径：收起入口三处都要有（开头 / 展开层内悬浮 / 末尾），
 * 否则用户得滚到底部才收得掉。开头/末尾两枚是**行**（见 `emitCollapseChips`）；
 * 第三枚是浮层：当某一档的展开层**横跨整个视口**（开头那枚已在视口上方、末尾那枚
 * 还在视口下方）时，用户在视口里能看到子行却够不到任何收起入口 ⇒ 给一个浮层入口。
 *
 * 返回最深的那一档（用户在看的通常是最内层），没有就返回 null，也不返回
 * `#seq` 之类的原始坐标。
 *
 * @param {{rows:object[], offsets:number[], scrollTop:number, viewportHeight:number}} input
 * @returns {{seq:number, level:number, label:string}|null}
 */
function collapseHintOf({ rows, offsets, scrollTop, viewportHeight }) {
  if (!Array.isArray(rows) || !Array.isArray(offsets)) return null
  if (!Number.isFinite(scrollTop) || !Number.isFinite(viewportHeight)) return null
  const bottom = scrollTop + Math.max(0, viewportHeight)
  let best = null
  for (let head = 0; head < rows.length; head += 1) {
    const row = rows[head]
    if (row?.kind !== 'expanded' || row.position !== 'head') continue
    let tail = -1
    for (let i = head + 1; i < rows.length; i += 1) {
      if (rows[i]?.kind === 'expanded' && rows[i].seq === row.seq && rows[i].position === 'tail') { tail = i; break }
    }
    if (tail < 0) continue
    const headBottom = (Number.isFinite(offsets[head]) ? offsets[head] : 0) + (row.height ?? ROW_H)
    const tailTop = Number.isFinite(offsets[tail]) ? offsets[tail] : 0
    if (headBottom > scrollTop) continue      // 开头那枚还在视口里 ⇒ 够得着
    if (tailTop < bottom) continue            // 末尾那枚已经进视口 ⇒ 够得着
    if (best === null || row.level > best.level) {
      best = { seq: row.seq, level: row.level, label: String(row.hintLabel ?? '') }
    }
  }
  return best
}

function visibleFrom(rows, offsets, scrollTop) {
  // Binary search (offsets are sorted): first row whose bottom edge is below
  // `scrollTop`. Keeps the regression fixed — never a per-row scan.
  let lo = 0
  let hi = rows.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (offsets[mid] + (rows[mid].height ?? ROW_H) <= scrollTop) lo = mid + 1
    else hi = mid
  }
  return Math.max(0, lo - 2)
}

/**
 * Clamp a computed row index into `[0, length]`.
 * Second line of defence: the window search is exact, but any future
 * change that lets a non-finite height in must not be able to render a
 * non-existent row. `NaN`/negative → 0, beyond the end → `length`.
 */
function clampIndex(value, length) {
  // NaN / undefined / non-numbers → 0; +Infinity → length (the end of the list).
  if (typeof value !== 'number' || Number.isNaN(value)) return 0
  return Math.min(Math.max(value, 0), length)
}

/** One past the last row whose top edge is above `bottom` (two rows of slack). */
function visibleTo(rows, offsets, bottom) {
  let lo = 0
  let hi = rows.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (offsets[mid] < bottom) lo = mid + 1
    else hi = mid
  }
  return Math.min(rows.length, lo + 2)
}

/**
 * Scroll anchoring (real-machine feedback: "收起后滚动位置跳动").
 *
 * A toggle changes the total row height by `delta` (negative when collapsing).
 * Rows BELOW the toggle shift by `delta`; when the toggle sits ABOVE the
 * viewport that shift would move the content under the viewport (a jump), so
 * `scrollTop` is moved by the same delta. A change entirely BELOW the viewport
 * needs no compensation — the browser only clamps the bottom edge.
 */
function anchoredScrollTop({ scrollTop, anchorOffset, delta }) {
  if (!Number.isFinite(delta) || delta === 0) return scrollTop
  if (!(anchorOffset < scrollTop)) return scrollTop
  return Math.max(0, scrollTop + delta)
}

/**
 * R24 \u2014 split the quiet changes into CONSECUTIVE runs. "Consecutive" means
 * adjacent in the timeline: a non-quiet boundary between two quiet ones starts a
 * new run (the measured data has 30 runs / 18 of length 1, so merging by
 * adjacency is the real shape — merging every quiet record regardless of
 * position would claim a continuity that is not there).
 * Only runs of \u22652 are merged into one expandable line; a run of 1 stays a
 * single visible row (never merged away).
 */
function quietRunsOf(versions, digests) {
  const list = Array.isArray(versions) ? versions : []
  const digestOf = (seq) => (digests instanceof Map ? digests.get(seq) : undefined)
  const runs = []
  let run = []
  for (const record of list) {
    // 0.4.148: 前像行（负占位 seq）不参与 quiet 分组（它不是读档点）。
    if (!record || record.preimage === true) continue
    if (!Number.isSafeInteger(record.boundarySeq) || record.boundarySeq < 0) continue
    if (digestOf(record.boundarySeq)?.quiet === true) {
      run.push(record)
    } else if (run.length > 0) {
      runs.push(run)
      run = []
    }
  }
  if (run.length > 0) runs.push(run)
  return runs
}
/**
 * R31 — the 「现在的路」 start line. The "start" of the live path is the
 * EARLIEST boundary (smallest boundarySeq — the list order is not trusted here):
 * its AI summary when there is one, else its verbatim continuation excerpt, else
 * the honest message count. Never a placeholder, never blank.
 */
function pathStartOf(versions, digests) {
  const list = Array.isArray(versions) ? versions : []
  // 0.4.148: 起点只认**全量读档点**。统一列表里 checkpoint 条目的
  // `boundarySeq = -(index+1)` 是渲染用占位，不是会话位置 ⇒ 显式跳过
  // （负值/非安全整数/`preimage` 行一律不参与"起点"）。
  const rows = list.filter((record) => record && record.preimage !== true
    && Number.isSafeInteger(record.boundarySeq) && record.boundarySeq >= 0)
  if (rows.length === 0) return null
  let first = rows[0]
  for (const record of rows) {
    if (record.boundarySeq < first.boundarySeq) first = record
  }
  const digest = digests instanceof Map ? digests.get(first.boundarySeq) : undefined
  return {
    summary: digest?.called === true && typeof digest.summary === 'string' ? digest.summary : null,
    text: typeof digest?.what?.new?.excerpt === 'string' ? digest.what.new.excerpt : '',
    count: first.messageCount,
  }
}

/**
 * P1 — Version timeline as an official conversation view tab (,
 * 0.4.2 trajectory-leverage): rendered in the `conversation.view` slot (a tab
 * next to 对话/轨迹). The versions data channel stays plugin-owned — the live
 * `session/projection` push frames arrive through
 * `useProjection('retrace/versions')` when present (zero polling), with the
 * HTTP `/versions` route as fallback — because versions are DERIVED data the
 * official event stream does not carry. The view shell, view switching,
 * paging and the trajectory handoff reuse the official mechanisms.
 */
/**
 * Export ONE restore entry as a STORE-method zip (pure, testable):
 *   manifest.json (always) + original.md (conversation text, when known)
 *   + every affected file at its relative path (bytes preserved; deleted
 *     entries only appear in the manifest, no file is fabricated).
 * Read-only: building the archive never calls a rollback op.
 */
const base64ToBytes = (value) => {
  if (typeof atob === 'function') {
    const binary = atob(String(value))
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
    return bytes
  }
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(String(value), 'base64'))
  throw new Error('base64 decoder unavailable')
}

export function buildRestoreArchive(payload) {
  const manifest = payload?.manifest ?? {}
  const files = Array.isArray(payload?.files) ? payload.files : []
  const entries = [{ path: 'manifest.json', bytes: new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`) }]
  const original = typeof payload?.originalText === 'string' ? payload.originalText : ''
  if (original !== '') entries.push({ path: 'original.md', bytes: new TextEncoder().encode(original) })
  for (const file of files) {
    if (!file || file.deleted === true || typeof file.path !== 'string' || typeof file.base64 !== 'string') continue
    entries.push({ path: file.path, bytes: base64ToBytes(file.base64) })
  }
  return {
    filename: typeof payload?.filename === 'string' && payload.filename !== '' ? payload.filename : 'retrace-export.zip',
    bytes: buildZip(entries),
    entries: entries.map((entry) => entry.path),
  }
}

/** Browser-only download helper for binary archives; absent DOM ⇒ explicit no-op. */
/**
 * 读档点搜索/类型过滤（纯函数）：按轮次（数字）或关键词（类型名/原文/版本号）过滤；
 * `kind === 'all'` 不过滤类型。返回保持原顺序的新数组。
 */
export function filterRestoreEntries(entries, { query = '', kind = 'all', t = null } = {}) {
  const list = Array.isArray(entries) ? entries : []
  const text = String(query ?? '').trim()
  const kindFilter = String(kind ?? 'all')
  const tr = typeof t === 'function' ? t : (key) => key
  return list.filter((entry) => {
    const entryKind = entry?.kind ?? ''
    if (kindFilter !== 'all' && entryKind !== kindFilter) return false
    if (text === '') return true
    const turn = Number.isSafeInteger(entry?.turn) ? String(entry.turn) : ''
    if (/^\d+$/.test(text)) return turn !== '' && turn === text
    const haystack = `${turn}\n${entry?.markerText ?? ''}\n${entry?.versionId ?? ''}\n${kindLabel(entryKind, tr)}\n${entry?.preimage === true ? 'preimage' : ''}`.toLowerCase()
    return haystack.includes(text.toLowerCase())
  })
}

/**
 * 读档点「骨架」：把扁平行按**轮次**分组（同轮编辑/删除/恢复等嵌套在一条轮次行下），
 * 默认展开一层（`closed` 只记显式收起的轮次）；轮次缺失的行保持原位。
 * 行的 `level` 统一 +1（分支缩进由调用方传入的 `row.branchLevel` 决定配色）。
 */
export function groupRestoreRowsByTurn(rows, { closed = new Set(), t = null } = {}) {
  const list = Array.isArray(rows) ? rows : []
  const groups = new Map()
  const order = []
  for (const row of list) {
    const turn = roundOf(row?.record?.turn) ?? roundOf(row?.turn)
    if (turn === null) continue
    if (!groups.has(turn)) { groups.set(turn, []); order.push(turn) }
    groups.get(turn).push(row)
  }
  const out = []
  const emitted = new Set()
  for (const row of list) {
    const turn = roundOf(row?.record?.turn) ?? roundOf(row?.turn)
    if (turn === null) { out.push(row); continue }
    if (emitted.has(turn)) continue
    emitted.add(turn)
    const members = groups.get(turn) ?? []
    const open = !(closed instanceof Set) || !closed.has(turn)
    out.push({
      kind: 'turn-group',
      turn,
      count: members.length,
      open,
      level: 0,
      height: 28,
      jumpSeq: members[0]?.record?.boundarySeq ?? members[0]?.seq ?? null,
      group: true,
    })
    if (!open) continue
    for (const member of members) out.push({ ...member, level: (Number.isInteger(member.level) ? member.level : 0) + 1 })
  }
  return out
}

/**
 * 多选导出（纯函数，只读）：把多条 `restoreExport` 载荷打成一个 zip。
 * - `manifest.json`：format/mode/exportFormat/count/entries（不含内部生成机制）；
 * - 每条：`entries/<n>-<versionId>/original.md` 或 `data.json`（按 format），
 *   以及该条的文件字节（base64 解码后原样放入同目录）。
 * 不做任何回档调用。格式 json ⇒ data.json（结构化原文+文件清单）；md ⇒ original.md。
 */
export function buildRestoreArchiveMulti(items, { format = 'json', filename = '' } = {}) {
  const list = Array.isArray(items) ? items.filter((item) => item && typeof item === 'object') : []
  const exportFormat = format === 'md' ? 'md' : 'json'
  const zipEntries = []
  const manifestEntries = []
  const encoder = new TextEncoder()
  list.forEach((item, index) => {
    const payload = item.payload ?? item
    const manifest = payload?.manifest ?? {}
    const versionId = String(item.versionId ?? manifest.versionId ?? `entry-${index + 1}`)
    const dir = `entries/${String(index + 1).padStart(3, '0')}-${versionId}`
    const originalText = typeof payload?.originalText === 'string' ? payload.originalText : ''
    const filePaths = []
    const files = Array.isArray(payload?.files) ? payload.files : []
    for (const file of files) {
      if (!file || file.deleted === true || typeof file.path !== 'string' || typeof file.base64 !== 'string') continue
      const rel = file.path.replace(/^\/+/, '')
      if (rel === '') continue
      zipEntries.push({ path: `${dir}/files/${rel}`, bytes: base64ToBytes(file.base64) })
      filePaths.push(rel)
    }
    if (exportFormat === 'md') {
      if (originalText !== '') zipEntries.push({ path: `${dir}/original.md`, bytes: encoder.encode(originalText) })
    } else {
      const data = {
        format: 'dsh-simple-chat-edit/restore-export-entry@1',
        versionId,
        kind: manifest.kind ?? item.kind ?? null,
        turn: Number.isSafeInteger(manifest.turn) ? manifest.turn : null,
        createdAt: manifest.createdAt ?? null,
        originalText,
        files: filePaths,
      }
      zipEntries.push({ path: `${dir}/data.json`, bytes: encoder.encode(`${JSON.stringify(data, null, 2)}\n`) })
    }
    manifestEntries.push({ versionId, files: filePaths, dir })
  })
  const manifest = {
    format: 'dsh-simple-chat-edit/restore-export@2',
    mode: 'multi',
    exportFormat,
    count: manifestEntries.length,
    entries: manifestEntries,
  }
  const entries = [
    { path: 'manifest.json', bytes: encoder.encode(`${JSON.stringify(manifest, null, 2)}\n`) },
    ...zipEntries,
  ]
  return {
    filename: typeof filename === 'string' && filename !== '' ? filename : `retrace-export-${manifestEntries.length}-${exportFormat}.zip`,
    bytes: buildZip(entries),
    entries: entries.map((entry) => entry.path),
    manifest,
  }
}

function downloadBytesFile(filename, bytes) {
  try {
    if (typeof Blob === 'undefined' || typeof document === 'undefined' || typeof URL === 'undefined'
      || typeof URL.createObjectURL !== 'function' || typeof document.createElement !== 'function') return false
    const blob = new Blob([bytes], { type: 'application/zip' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = filename
    anchor.rel = 'noopener'
    document.body?.appendChild?.(anchor)
    anchor.click?.()
    anchor.remove?.()
    if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url)
    return true
  } catch { return false }
}


/** One preview modal for BOTH sources (risk note + per-file actions + stale). */
/** 字节数的可读形态（审计统计 / 输出导出用）。 */
function bytesLabel(bytes) {
  const n = Number(bytes)
  if (!Number.isFinite(n) || n <= 0) return '0 B'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

/** 时间戳（事件 time 可能是 ISO 串或 epoch）→ 本地 HH:MM:SS；坏值原样返回。 */
function clockOf(time) {
  if (typeof time === 'number' && Number.isFinite(time)) return new Date(time).toLocaleTimeString()
  if (typeof time === 'string' && time !== '') {
    const date = new Date(time)
    if (!Number.isNaN(date.getTime())) return date.toLocaleTimeString()
    return time
  }
  return ''
}

/**
 * 「审计」模态：Manage Edits 里的只读工具考古面（替代已删除的 retrace CLI）。
 *   · index   → 统计格 + 命令分布
 *   · query   → 命令正则搜索（结果可展开输出）
 *   · extract → 工具输出打包成 zip（manifest.json + outputs/*.txt）
 * 一次取统计；搜索/导出各自按需请求 host，不在客户端缓存全量日志。
 */
function AuditDialog({ sessionId, t, onClose }) {
  const [stats, setStats] = useState(null)
  const [error, setError] = useState(null)
  const [pattern, setPattern] = useState('')
  const [search, setSearch] = useState(null)
  const [openOutputs, setOpenOutputs] = useState(() => new Set())
  const [minSize, setMinSize] = useState('50')
  const [exportState, setExportState] = useState(null)

  useEffect(() => {
    let alive = true
    callOp('auditStats', { sessionId }).then((envelope) => {
      if (!alive) return
      if (!envelope || envelope.ok !== true) throw new Error(envelope?.error?.message ?? 'auditStats failed')
      setStats(envelope.value?.stats ?? null)
    }).catch((cause) => { if (alive) setError(cause?.message ?? String(cause)) })
    return () => { alive = false }
  }, [sessionId])

  const runSearch = () => {
    setSearch({ loading: true, rows: [], total: 0, matched: 0, truncated: false })
    callOp('searchToolCalls', { sessionId, pattern, limit: 100 }).then((envelope) => {
      if (!envelope || envelope.ok !== true) throw new Error(envelope?.error?.message ?? 'searchToolCalls failed')
      const value = envelope.value ?? {}
      setSearch({
        loading: false,
        rows: Array.isArray(value.rows) ? value.rows : [],
        total: Number(value.total) || 0,
        matched: Number(value.matched) || 0,
        truncated: value.truncated === true,
      })
    }).catch((cause) => setSearch({ loading: false, error: cause?.message ?? String(cause), rows: [], total: 0, matched: 0 }))
  }

  const runExport = () => {
    setExportState({ loading: true })
    callOp('exportToolOutputs', { sessionId, pattern, minSize: Number(minSize) || 0 }).then((envelope) => {
      if (!envelope || envelope.ok !== true) throw new Error(envelope?.error?.message ?? 'exportToolOutputs failed')
      const value = envelope.value ?? {}
      const rows = Array.isArray(value.rows) ? value.rows : []
      if (rows.length === 0) {
        setExportState({ done: true, count: 0, bytes: 0, truncated: 0, empty: true })
        return
      }
      const encoder = new TextEncoder()
      const safe = (text) => String(text).replace(/[^\w.-]+/g, '_').slice(0, 48)
      const entries = rows.map((row, index) => ({
        path: `outputs/${String(index + 1).padStart(3, '0')}-${safe(row.name || 'tool')}-${safe(row.callId)}.txt`,
        bytes: encoder.encode(`${row.command ? `# command: ${row.command}\n` : ''}# tool: ${row.name || ''}\n# call: ${row.callId}\n# seq: ${row.seq}\n\n${row.text ?? ''}\n`),
      }))
      const manifest = {
        format: 'dsh-simple-chat-edit/tool-outputs@1',
        sessionId,
        pattern,
        minSize: Number(minSize) || 0,
        count: rows.length,
        truncated: Number(value.truncated) || 0,
        total: Number(value.total) || 0,
        matched: Number(value.matched) || 0,
        exportedAt: new Date().toISOString(),
        outputs: rows.map((row, index) => ({ path: entries[index].path, callId: row.callId, name: row.name, command: row.command, size: row.size, seq: row.seq })),
      }
      entries.push({ path: 'manifest.json', bytes: encoder.encode(`${JSON.stringify(manifest, null, 2)}\n`) })
      const bytes = buildZip(entries)
      const idPart = String(sessionId).replace(/^session-/, '').slice(0, 8) || 'unknown'
      const ok = downloadBytesFile(`retrace-tool-outputs-${idPart}.zip`, bytes)
      const sum = rows.reduce((total, row) => total + (Number(row.size) || 0), 0)
      setExportState({ done: true, count: rows.length, bytes: sum, truncated: Number(value.truncated) || 0, saved: ok })
    }).catch((cause) => setExportState({ error: cause?.message ?? String(cause) }))
  }

  const toggleOutput = (callId) => setOpenOutputs((prev) => {
    const next = new Set(prev)
    if (next.has(callId)) next.delete(callId)
    else next.add(callId)
    return next
  })

  const statCells = stats === null ? [] : [
    ['audit.stats.calls', stats.calls],
    ['audit.stats.results', stats.results],
    ['audit.stats.paired', stats.paired],
    ['audit.stats.orphans', stats.orphans],
    ['audit.stats.pairingRate', `${Math.round((Number(stats.pairingRate) || 0) * 100)}%`],
    ['audit.stats.outputBytes', bytesLabel(stats.outputBytes)],
    ['audit.stats.commands', stats.commands?.distinct ?? 0],
  ]

  return createElement(ModalFrame, { wide: true }, [
    createElement('div', { key: 'head', className: 'dsh-rt-modal-head' }, [
      createElement('span', { key: 'title', className: 'dsh-rt-modal-title' }, t('audit.title')),
      createElement('button', { key: 'close', type: 'button', className: 'dsh-rt-chip dsh-rt-modal-close', onClick: onClose }, t('audit.close')),
    ]),
    createElement('div', { key: 'body', className: 'dsh-rt-audit-body' }, [
      error !== null && createElement('div', { key: 'error', className: 'dsh-rt-error' }, t('audit.failed', { message: error })),
      stats === null && error === null && createElement('div', { key: 'loading', className: 'dsh-rt-audit-note' }, t('audit.loading')),
      stats !== null && createElement('div', { key: 'stats', className: 'dsh-rt-audit-stats' }, statCells.map(([labelKey, value]) =>
        createElement('div', { key: labelKey, className: 'dsh-rt-stat' }, [
          createElement('span', { key: 'value', className: 'dsh-rt-stat-value' }, String(value)),
          createElement('span', { key: 'label', className: 'dsh-rt-stat-label' }, t(labelKey)),
        ]))),
      stats !== null && Array.isArray(stats.commands?.top) && stats.commands.top.length > 0 && createElement('div', { key: 'top', className: 'dsh-rt-audit-section' }, [
        createElement('div', { key: 'title', className: 'dsh-rt-audit-section-title' }, t('audit.topTitle')),
        ...stats.commands.top.map((row, index) => createElement('div', { key: `cmd-${index}`, className: 'dsh-rt-command-row' }, [
          createElement('span', { key: 'text', className: 'dsh-rt-command-text', title: row.command }, row.command === '(no-command)' ? t('audit.commandNone') : row.command),
          createElement('span', { key: 'count', className: 'dsh-rt-command-count' }, `×${row.count}`),
        ])),
      ]),

      createElement('div', { key: 'search', className: 'dsh-rt-audit-section' }, [
        createElement('div', { key: 'title', className: 'dsh-rt-audit-section-title' }, t('audit.searchTitle')),
        createElement('div', { key: 'actions', className: 'dsh-rt-audit-actions' }, [
          createElement('input', {
            key: 'pattern',
            type: 'search',
            className: 'dsh-rt-search',
            value: pattern,
            placeholder: t('audit.searchPlaceholder'),
            'aria-label': t('audit.searchPlaceholder'),
            onChange: (event) => setPattern(event.target.value),
            onKeyDown: (event) => { if (event.key === 'Enter') runSearch() },
          }),
          createElement('button', {
            key: 'run',
            type: 'button',
            className: 'dsh-rt-chip',
            disabled: search?.loading === true,
            onClick: runSearch,
          }, search?.loading === true ? t('audit.searching') : t('audit.search')),
        ]),
        search?.error !== undefined && createElement('div', { key: 'search-error', className: 'dsh-rt-error' }, t('audit.failed', { message: search.error })),
        search !== null && search.loading !== true && search.error === undefined && createElement('div', { key: 'search-total', className: 'dsh-rt-audit-note' },
          t('audit.searchTotal', { matched: search.matched, total: search.total })),
        search !== null && search.loading !== true && search.error === undefined && search.rows.length === 0 && createElement('div', { key: 'search-empty', className: 'dsh-rt-audit-note' }, t('audit.searchEmpty')),
        search !== null && search.rows.length > 0 && createElement('div', { key: 'calls', className: 'dsh-rt-call-list' }, search.rows.map((row) =>
          createElement('div', { key: row.callId, className: 'dsh-rt-call' }, [
            createElement('div', { key: 'head', className: 'dsh-rt-call-head' }, [
              createElement('span', { key: 'name', className: 'dsh-rt-call-name' }, row.name || 'tool'),
              createElement('span', { key: 'command', className: 'dsh-rt-call-command', title: row.command }, row.command === '' ? t('audit.commandNone') : row.command),
              createElement('span', { key: 'size', className: 'dsh-rt-call-size' }, row.hasOutput ? bytesLabel(row.outputBytes) : t('audit.noOutput')),
            ]),
            row.hasOutput && openOutputs.has(row.callId) !== true && row.outputPreview !== '' && createElement('div', { key: 'preview', className: 'dsh-rt-call-preview' }, row.outputPreview),
            row.hasOutput && openOutputs.has(row.callId) === true && createElement('pre', { key: 'output', className: 'dsh-rt-call-output' },
              `${row.output ?? row.outputPreview}${row.outputTruncated === true ? '\n…（已截断）' : ''}`),
            row.hasOutput && createElement('button', {
              key: 'toggle',
              type: 'button',
              className: 'dsh-rt-chip dsh-rt-call-toggle',
              onClick: () => toggleOutput(row.callId),
            }, openOutputs.has(row.callId) === true ? t('audit.collapse') : t('audit.expand')),
          ]))),
      ]),

      createElement('div', { key: 'export', className: 'dsh-rt-audit-section' }, [
        createElement('div', { key: 'title', className: 'dsh-rt-audit-section-title' }, t('audit.exportTitle')),
        createElement('div', { key: 'actions', className: 'dsh-rt-audit-actions' }, [
          createElement('label', { key: 'min', className: 'dsh-rt-audit-note' }, t('audit.minSize')),
          createElement('input', {
            key: 'min-input',
            type: 'number',
            min: 0,
            className: 'dsh-rt-filter dsh-rt-min-size',
            value: minSize,
            'aria-label': t('audit.minSize'),
            onChange: (event) => setMinSize(event.target.value),
          }),
          createElement('button', {
            key: 'run',
            type: 'button',
            className: 'dsh-rt-chip',
            disabled: exportState?.loading === true,
            onClick: runExport,
          }, exportState?.loading === true ? t('audit.exporting') : t('audit.export')),
        ]),
        exportState?.error !== undefined && createElement('div', { key: 'export-error', className: 'dsh-rt-error' }, t('audit.failed', { message: exportState.error })),
        exportState?.empty === true && createElement('div', { key: 'export-empty', className: 'dsh-rt-audit-note' }, t('audit.exportEmpty')),
        exportState?.done === true && exportState.empty !== true && createElement('div', { key: 'export-done', className: 'dsh-rt-audit-note' },
          t('audit.exported', { count: exportState.count, bytes: exportState.bytes })
          + (exportState.truncated > 0 ? t('audit.exportTruncated', { count: exportState.truncated }) : '')),
      ]),
    ]),
  ])
}

/**
 * 「文件」模态：会话内 write/edit 重放出的逐文件版本时间线 + 行级 diff
 * （替代 CLI 的 file-history / file-diff）。左列文件、右列版本与 diff；
 * 默认选中最后两个版本，任意两版可对比。
 */
function FilesDialog({ sessionId, t, onClose }) {
  const [files, setFiles] = useState(null)
  const [error, setError] = useState(null)
  const [path, setPath] = useState('')
  const [baseSeq, setBaseSeq] = useState(null)
  const [compareSeq, setCompareSeq] = useState(null)
  const [diff, setDiff] = useState(null)
  const [diffError, setDiffError] = useState(null)

  useEffect(() => {
    let alive = true
    callOp('fileHistory', { sessionId }).then((envelope) => {
      if (!alive) return
      if (!envelope || envelope.ok !== true) throw new Error(envelope?.error?.message ?? 'fileHistory failed')
      const list = Array.isArray(envelope.value?.files) ? envelope.value.files : []
      setFiles(list)
      if (list.length > 0) setPath(list[0].path)
    }).catch((cause) => { if (alive) setError(cause?.message ?? String(cause)) })
    return () => { alive = false }
  }, [sessionId])

  const versions = Array.isArray(files) ? (files.find((file) => file.path === path)?.versions ?? []) : []

  useEffect(() => {
    if (versions.length === 0) { setBaseSeq(null); setCompareSeq(null); return }
    if (versions.length === 1) { setBaseSeq(null); setCompareSeq(versions[0].seq); return }
    setBaseSeq(versions[versions.length - 2].seq)
    setCompareSeq(versions[versions.length - 1].seq)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, files])

  useEffect(() => {
    if (path === '' || !Number.isSafeInteger(baseSeq) || !Number.isSafeInteger(compareSeq) || baseSeq === compareSeq) {
      setDiff(null)
      setDiffError(null)
      return undefined
    }
    let alive = true
    setDiff(null)
    setDiffError(null)
    callOp('fileDiff', { sessionId, path, fromSeq: baseSeq, toSeq: compareSeq }).then((envelope) => {
      if (!alive) return
      if (!envelope || envelope.ok !== true) throw new Error(envelope?.error?.message ?? 'fileDiff failed')
      const value = envelope.value
      if (value?.ok !== true) throw new Error(value?.error?.message ?? 'fileDiff failed')
      setDiff(value)
    }).catch((cause) => { if (alive) setDiffError(cause?.message ?? String(cause)) })
    return () => { alive = false }
  }, [sessionId, path, baseSeq, compareSeq])

  const indexOfSeq = (seq) => versions.findIndex((version) => version.seq === seq)
  const diffLines = Array.isArray(diff?.lines) ? diff.lines : []
  const shownLines = diffLines.slice(0, 800)

  return createElement(ModalFrame, { wide: true }, [
    createElement('div', { key: 'head', className: 'dsh-rt-modal-head' }, [
      createElement('span', { key: 'title', className: 'dsh-rt-modal-title' }, t('files.title')),
      createElement('button', { key: 'close', type: 'button', className: 'dsh-rt-chip dsh-rt-modal-close', onClick: onClose }, t('files.close')),
    ]),
    error !== null && createElement('div', { key: 'error', className: 'dsh-rt-error' }, t('files.failed', { message: error })),
    files === null && error === null && createElement('div', { key: 'loading', className: 'dsh-rt-audit-note' }, t('files.loading')),
    files !== null && files.length === 0 && createElement('div', { key: 'empty', className: 'dsh-rt-audit-note' }, t('files.empty')),
    files !== null && files.length > 0 && createElement('div', { key: 'body', className: 'dsh-rt-files-body' }, [
      createElement('div', { key: 'list', className: 'dsh-rt-files-list' }, files.map((file) =>
        createElement('button', {
          key: file.path,
          type: 'button',
          className: 'dsh-rt-file-item',
          'data-active': file.path === path ? '1' : '0',
          title: file.path,
          onClick: () => setPath(file.path),
        }, [
          createElement('span', { key: 'path', className: 'dsh-rt-file-path' }, file.path),
          createElement('span', { key: 'meta', className: 'dsh-rt-file-meta' }, t('files.versions', { count: file.versions.length })),
        ]))),
      createElement('div', { key: 'main', className: 'dsh-rt-files-main' }, [
        createElement('div', { key: 'versions', className: 'dsh-rt-version-list' }, [
          versions.length > 0 && createElement('div', { key: 'head', className: 'dsh-rt-version-head' }, [
            createElement('span', { key: 'base' }, t('files.base')),
            createElement('span', { key: 'compare' }, t('files.compare')),
            createElement('span', { key: 'version' }, t('files.versionColumn')),
            createElement('span', { key: 'meta' }, t('files.sizeColumn')),
          ]),
          ...versions.map((version) =>
          createElement('div', { key: version.seq, className: 'dsh-rt-version-pick' }, [
            createElement('input', {
              key: 'base',
              type: 'radio',
              className: 'dsh-rt-version-radio',
              name: `retrace-base-${path}`,
              checked: baseSeq === version.seq,
              'aria-label': `${t('files.base')} v${indexOfSeq(version.seq) + 1}`,
              onChange: () => setBaseSeq(version.seq),
            }),
            createElement('input', {
              key: 'compare',
              type: 'radio',
              className: 'dsh-rt-version-radio',
              name: `retrace-compare-${path}`,
              checked: compareSeq === version.seq,
              'aria-label': `${t('files.compare')} v${indexOfSeq(version.seq) + 1}`,
              onChange: () => setCompareSeq(version.seq),
            }),
            createElement('span', { key: 'label', className: 'dsh-rt-version-label' },
              `v${indexOfSeq(version.seq) + 1} · ${version.kind}`),
            createElement('span', { key: 'meta', className: 'dsh-rt-version-meta' },
              `${version.size} chars · ${clockOf(version.time)}`),
          ]))]),
        versions.length === 1 && createElement('div', { key: 'single', className: 'dsh-rt-audit-note' }, t('files.singleVersion')),
        versions.length > 1 && baseSeq === null && createElement('div', { key: 'pick', className: 'dsh-rt-audit-note' }, t('files.selectTwo')),
        diffError !== null && createElement('div', { key: 'diff-error', className: 'dsh-rt-error' }, t('files.diffFailed', { message: diffError })),
        diff !== null && createElement('div', { key: 'diff-wrap', className: 'dsh-rt-audit-section' }, [
          createElement('div', { key: 'summary', className: 'dsh-rt-diff-summary' }, [
            createElement('span', { key: 'title', className: 'dsh-rt-audit-section-title' },
              t('files.diffTitle', { from: `v${indexOfSeq(diff.from.seq) + 1}`, to: `v${indexOfSeq(diff.to.seq) + 1}` })),
            createElement('span', { key: 'add', className: 'dsh-rt-diff-add' }, t('files.added', { count: diff.added })),
            createElement('span', { key: 'del', className: 'dsh-rt-diff-del' }, t('files.removed', { count: diff.removed })),
            diffLines.length === 0 && createElement('span', { key: 'same' }, t('files.same')),
          ]),
          createElement('div', { key: 'diff', className: 'dsh-rt-diff' }, shownLines.map((line, index) =>
            createElement('div', { key: index, className: 'dsh-rt-diff-line', 'data-op': line.op }, [
              createElement('span', { key: 'sign', className: 'dsh-rt-diff-sign' }, line.op === 'add' ? '+' : (line.op === 'del' ? '−' : ' ')),
              createElement('span', { key: 'text' }, line.text),
            ]))),
          diffLines.length > shownLines.length && createElement('div', { key: 'truncated', className: 'dsh-rt-audit-note' }, t('files.truncated')),
        ]),
      ]),
    ]),
  ])
}

function RetraceView({ sessionId, useChat, useProjection, t, actions, store }) {
  const [versions, setVersions] = useState(null)
  // Host-side surface replacements filtered out of the list (count only).
  const [hostReplacements, setHostReplacements] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  // git 状态三态（0.4.135 特性②「一键 git init」判空放行）：
  //   undefined = 还没拿到 /git/status 的答复（config.git=false / 请求失败）⇒ git 行不渲染；
  //   null      = 拿到答复且 `value:null`（非仓）⇒ **渲染 init 按钮**（此前被 `git !== null`
  //               的渲染门吃掉 —— 恰好在要修的非仓场景里不给入口，特性②的真缺陷）；
  //   {…}       = 仓库状态；有 headHash ⇒ 仓库行，无 headHash ⇒ init 按钮。
  const [git, setGit] = useState(undefined)
  const [gitBusy, setGitBusy] = useState(false)
  // 展开态全文（GET /boundaryFull）：点开一行才懒加载那一条边界的全量，一次请求终身持有；
  // 读取失败就保持摘要形态（不重试、不刷错误 ⇒ 行本身已经诚实说明截断）。
  const [fullTexts, setFullTexts] = useState(new Map())
  const fullTextReqRef = useRef(new Set())
  const loadFullText = (seq) => {
    if (!Number.isSafeInteger(seq)) return
    if (fullTexts.has(seq) || fullTextReqRef.current.has(seq)) return
    fullTextReqRef.current.add(seq)
    timelineGet(`/boundaryFull?sessionId=${encodeURIComponent(sessionId)}&seq=${seq}`)
      .then((body) => (body && body.ok === true && body.value ? body.value : null))
      .then((value) => {
        if (value === null || value === undefined || !Array.isArray(value.replaced)) return
        setFullTexts((prev) => {
          const next = new Map(prev)
          next.set(seq, value)
          return next
        })
      })
      .catch(() => {})
  }
  const [preview, setPreview] = useState(null)
  const [previewScope, setPreviewScope] = useState('both')
  // 语义会话标识：默认空,异步从 host 会话标识表拿（工作区+序号语义）。
  // 不用 FNV 兜底显示——该规则产出的是语义码,不是随机 hash。
  const [badge, setBadge] = useState('')
  const [rollbackBusy, setRollbackBusy] = useState(false)
  const [scrollTop, setScrollTop] = useState(0)
  const [doctor, setDoctor] = useState(null)
  // issue #7:历史版本往标题写过「[会话标识]」前缀 ⇒ 这里给一个**手动清理**入口(只重命名标题,
  // 不动会话内容)。状态机:null | {busy} | {done:{scanned,restored,skipped,failed}} | {error}
  const [titleClean, setTitleClean] = useState(null)
  // boundarySeq → boundary digest record (`what` + optional `summary`). Not in
  // the projection wire; fetched once per open and refreshed with the list.
  const [digests, setDigests] = useState(null)
  // Server outline forest (`value.tree`) — null when absent (flat fallback).
  const [tree, setTree] = useState(null)
  // Explicit expand toggles: seq → bool (outline nesting).
  const [expanded, setExpanded] = useState(null)
  // 「现在的路」与「简单改动」块默认折叠（不持久化）。
  const [pathOpen, setPathOpen] = useState(false)
  const [quietOpen, setQuietOpen] = useState(false)
  // R24: expanded ≥2-runs inside the quiet block (`quiet:<seq>` → bool).
  const [openRuns, setOpenRuns] = useState(null)
  // Row-level detail (`boundarySeq` → bool): reveals the extra content lines.
  const [detailOpen, setDetailOpen] = useState(null)
  // 统一恢复列表（读档点 + 检查点前像）：server 合并排序（轮次/时间）+ 分页。
  const [restorePage, setRestorePage] = useState({ loading: true, error: null, entries: null, total: 0, hasMore: false, limit: 20, unavailable: false })
  // 读档点骨架/搜索/多选导出：轮次分组默认展开一层；搜索只影响已加载页。
  const [restoreQuery, setRestoreQuery] = useState('')
  const [restoreKind, setRestoreKind] = useState('all')
  const [closedTurns, setClosedTurns] = useState(() => new Set())
  const [selectedIds, setSelectedIds] = useState(() => new Set())
  const [exportFormat, setExportFormat] = useState('json')
  // Manage Edits 审计 / 文件版本模态（替代已删除 CLI 的 index/query/extract/file-history/file-diff）。
  const [auditOpen, setAuditOpen] = useState(false)
  const [filesOpen, setFilesOpen] = useState(false)

  // Live push-frame path (projection standard kit) — falls back to HTTP.
  const projected = typeof useProjection === 'function' ? useProjection('retrace/versions') : undefined

  // Chat node source for jumps: `useChat` is a `conversation.view` standard prop
  // (host contract; the host's own chat view reads `useChat((s) => s.nodes)`).
  // The ref keeps the LATEST nodes readable from the click handler; because it
  // only updates on render, jumpToAnchor must resolve the key BEFORE the tab
  // switch unmounts this view.
  const chatNodes = useChatNodes(useChat)
  const chatNodesRef = useRef(chatNodes)
  chatNodesRef.current = chatNodes
  const chatOrder = useChatOrder(useChat)

  useEffect(() => {
    if (projected && Array.isArray(projected.versions)) setVersions(projected.versions)
    if (Number.isSafeInteger(projected?.hostReplacementCount)) setHostReplacements(projected.hostReplacementCount)
  }, [projected])

  const refresh = () => {
    setLoading(true)
    setError(null)
    refreshDigests()
    timelineGet(`/versions?sessionId=${encodeURIComponent(sessionId)}`)
      .then((result) => {
        if (!result || result.ok !== true) throw new Error(result?.error?.message ?? 'versions failed')
        setVersions(result.value?.versions ?? [])
        if (Number.isSafeInteger(result.value?.hostReplacementCount)) setHostReplacements(result.value.hostReplacementCount)
      })
      .catch((cause) => setError(cause?.message ?? 'timeline error'))
      .finally(() => setLoading(false))
  }

  /** Fetch the boundary digests (`what`) + any stored summaries for this session. */
  const refreshDigests = () => {
    fetchBoundaryDigests(sessionId).then((value) => {
      setDigests(indexDigests(value))
      setTree(indexTree(value))
      if (Number.isSafeInteger(value?.hostReplacementCount)) setHostReplacements(value.hostReplacementCount)
    })
  }

  const refreshGit = () => {
    if (getConfig().git !== true) return
    timelineGet(`/git/status?sessionId=${encodeURIComponent(sessionId)}`)
      // `value:null`（非仓）与"没拿到答复"必须区分：前者给 init 入口，后者不猜状态
      // （避免在仓里误引导 init；服务端护栏①也会拒，但界面不该先误导）。
      .then((result) => setGit(result?.ok === true ? (result.value ?? null) : undefined))
      .catch(() => setGit(undefined))
  }

  // Mount-time load: projection push frames arrive live when the host mounts
  // the registry; HTTP is the on-demand fallback for minimal compositions.
  //
  // ⚠️ 真机空列表故障：兜底规则此前是 `projected === undefined` —— 只覆盖
  // "**完全没有**投影"。宿主注册了投影单元、但这一帧的 view 不含 `versions`（冷启动/
  // 首帧未就绪/注册表存在而数据还没折出来）时，`projected` 是**有值的**、`versions`
  // 却读不到 ⇒ 既不用它、也**不走 HTTP 兜底** ⇒ 读档点永远显示"还没有读档点"，
  // 而且不报错（静默降级）。规则改为"**读不到 versions 数组就兜底**"。
  useEffect(() => {
    if (!projected || !Array.isArray(projected.versions)) refresh()
    refreshGit()
    // The digest/summary read is independent of the versions source (projection
    // or HTTP) and must run even when push frames are live.
    refreshDigests()
    // Compression pre-check: flag turn-null markers that would break /compact.
    timelineGet(`/doctor?sessionId=${encodeURIComponent(sessionId)}`)
      .then((result) => setDoctor(result?.ok === true ? result.value : null))
      .catch(() => setDoctor(null))
    // 会话绑定标识（session binding id）—— **只读读取**：不重命名、不写标题、
    // 不改会话内容（issue #7 对外口径）。读取失败不静默（宿主日志）。
    // 语义会话标识：host 会话标识表优先（工作区+序号）；表里没有的会话
    // 由 host 的解析器按"钉住 + 追加"给出，不再回退 FNV。
    callOp('sessionBadge', { sessionId }).then((result) => {
      if (result && result.ok === true && typeof result.value?.badge === 'string') {
        setBadge(result.value.badge)
        rememberBadge(sessionId, result.value.badge)
        // 码刚到手 ⇒ 重扫一次侧栏（冷启动时 badgeMap 可能还没到，行上没有徽标）。
        refreshSidebarBadges()
      } else {
        reportBadgeFailure('sessionBadge', result?.error?.message ?? 'response has no badge')
      }
    }).catch((cause) => reportBadgeFailure('sessionBadge', cause))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ---- 统一恢复列表（读档点 + 检查点前像）----
  // restoreList 不可用（旧宿主 / 测试桩）⇒ entries=null，回退到原 versions 列表。
  // 0.4.148（P2 修复，取"真 offset 分页"路线）：
  //   旧实现恒 `offset:0` + `limit+20`，服务端钳 limit≤100 ⇒ 超过 100 条后
  //   「加载更多」永远请求同一页、hasMore 恒 true（按钮不灭）。现在按真实
  //   offset 追加：每次 offset = 已显示条数、limit = 20，直到 hasMore=false。
  //   选它而不是"把上限抬到 500"：上限分页只是把不可达点后移，无法覆盖任意
  //   规模；offset 分页对任意条数都可达，且服务端 mergeRestoreEntries 已支持。
  const loadRestore = ({ offset = 0, limit = 20, append = false } = {}) => {
    setRestorePage((prev) => ({ ...prev, loading: true, error: null, limit, offset }))
    callOp('restoreList', { sessionId, offset, limit }).then((envelope) => {
      const value = envelope?.value
      if (!envelope || envelope.ok !== true || !Array.isArray(value?.entries)) {
        // 旧宿主（无 restoreList）⇒ explicit "too old" notice; never a silent
        // partial list. Other failures keep their readable error.
        const missing = envelope?.ok === false && envelope?.error?.code === 'unknown-op'
        setRestorePage({
          loading: false,
          error: missing ? null : (envelope?.ok === false ? String(envelope?.error?.message ?? 'restoreList failed') : null),
          entries: null, total: 0, hasMore: false, limit, offset, unavailable: missing,
        })
        return
      }
      setRestorePage((prev) => {
        const entries = append ? [...(Array.isArray(prev.entries) ? prev.entries : []), ...value.entries] : value.entries
        return {
          loading: false,
          error: null,
          entries,
          total: Number.isSafeInteger(value.total) ? value.total : entries.length,
          hasMore: value.hasMore === true,
          limit,
          offset,
          unavailable: false,
        }
      })
    }).catch((cause) => {
      const text = String(cause?.message ?? cause)
      const missing = /\b404\b/.test(text)
      setRestorePage((prev) => ({ ...prev, loading: false, entries: null, error: missing ? null : text, unavailable: missing }))
    })
  }
  useEffect(() => {
    loadRestore({ offset: 0, limit: 20 })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId])

  const staleOf = (envelope) => {
    const code = envelope?.error?.code ?? 'internal'
    const staleCodes = ['preview-expired', 'file-conflict', 'version-invalid']
    return { code, error: envelope?.error?.message ?? String(code), stale: staleCodes.includes(code) }
  }
  // 读档点错误走既有可读文案（error.rollbackPreview / error.rollback）；检查点用原始码文案。
  const previewErrorText = (mode, cause) => (mode === 'readpoint'
    ? rollbackFailureText('error.rollbackPreview', typeof cause === 'string' ? cause : cause?.message ?? String(cause), t)
    : String(cause?.message ?? cause))

  /**
   * 导出另存为：只打包该条目内容（zip：manifest.json + 文件前像 / original.md），
   * 导出只读：不调用回档、不改工作区。检查点前像由 host 读取（只读 op），失败则退化为
   * 仅 manifest 的归档并显式提示。
   */
  const exportRestoreEntry = (record) => {
    const fallback = {
      filename: `retrace-${record.preimage === true ? 'checkpoint' : 'readpoint'}-${record.turn ?? 'x'}-${record.versionId}.zip`,
      manifest: {
        format: 'dsh-simple-chat-edit/restore-export@1',
        source: record.preimage === true ? 'checkpoint' : 'readpoint',
        versionId: record.versionId,
        kind: record.kind,
        turn: Number.isSafeInteger(record.turn) ? record.turn : null,
        createdAt: record.createdAt ?? null,
        files: [],
        note: 'host export unavailable; manifest only',
      },
      files: [],
      originalText: record.markerText ?? '',
    }
    const download = (payload) => {
      const archive = buildRestoreArchive(payload)
      downloadBytesFile(archive.filename, archive.bytes)
    }
    callOp('restoreExport', { sessionId, versionId: record.versionId }).then((envelope) => {
      download(envelope?.ok === true && envelope.value ? envelope.value : fallback)
    }).catch(() => download(fallback))
  }

  /** 多选导出（只读）：逐条取 export 载荷 → 合并成一个 zip（manifest+原文/文件字节）。 */
  const exportSelected = () => {
    if (selectedEntries.length === 0) return
    const fallbackFor = (record) => ({
      manifest: {
        format: 'dsh-simple-chat-edit/restore-export@1',
        source: record.preimage === true ? 'checkpoint' : 'readpoint',
        versionId: record.versionId,
        kind: record.kind,
        turn: Number.isSafeInteger(record.turn) ? record.turn : null,
        createdAt: record.createdAt ?? null,
        files: [],
        note: 'host export unavailable; manifest only',
      },
      files: [],
      originalText: record.markerText ?? '',
    })
    Promise.all(selectedEntries.map((record) => callOp('restoreExport', { sessionId, versionId: record.versionId })
      .then((envelope) => (envelope?.ok === true && envelope.value ? envelope.value : fallbackFor(record)))
      .catch(() => fallbackFor(record)))).then((payloads) => {
      const archive = buildRestoreArchiveMulti(payloads.map((payload, index) => ({ payload, versionId: selectedEntries[index]?.versionId })), { format: exportFormat })
      downloadBytesFile(archive.filename, archive.bytes)
    }).catch((cause) => {
      reportBadgeFailure('restoreExport', `多选导出失败: ${cause?.message ?? cause}`)
    })
  }

  // Jump: switch to the chat tab (tab-bar click — `actions?.setView?.()` is a
  // silent no-op for store-less third-party views), page up via the session
  // store's official `loadThrough(seq)` until the anchor seq is loaded, then
  // scroll the chat row into view. Node lookup rides the `useChat` standard
  // prop (the client Session controller's snapshot has no chat nodes).
  // The whole flow runs here because the view switch unmounts this view.
  const jump = (boundarySeq) => jumpToAnchor(store, boundarySeq, () => chatNodesRef.current)
  // 「跳转」跳到这一档**现在对应的那条消息**（② 现在这条）；读端没给出对应物时
  // 退回原来的边界 seq（纯导航，不改语义、不新增入口）。
  const jumpRow = (row) => jump(jumpTargetOf(row))

  const requestPreview = (record, options = {}) => {
    // Quiet changes touched no artifacts: their rollback is CONTEXT ONLY.
    const contextOnly = options.contextOnly === true
    const scope = contextOnly ? 'context' : 'both'
    setPreviewScope(scope)
    setPreview({ record, versionId: record.versionId, kind: record.kind, boundarySeq: record.boundarySeq, contextOnly, data: null, error: null, stale: false })
    callOp('rollback/preview', { sessionId, versionId: record.versionId, scope }).then((result) => {
      setPreview((prev) => {
        if (!prev || prev.versionId !== record.versionId) return prev
        if (result?.ok !== true) {
          const code = result?.error?.code ?? 'internal'
          const stale = ['preview-expired', 'file-conflict', 'version-invalid'].includes(code)
          return { ...prev, data: null, error: stale ? null : rollbackFailureText('error.rollbackPreview', result?.error?.message ?? null, t), stale }
        }
        const hasFiles = result.value?.hasFilePreimage !== false
        const pending = result.value?.pending === true
        if (!hasFiles || pending) setPreviewScope('context')
        return { ...prev, data: result.value, error: null, stale: false, hasFilePreimage: hasFiles, pending }
      })
    }).catch((cause) => {
      // rejected callOp（非 2xx / 传输失败）此前**完全被吞**——预览
      // 永久停在「加载中…」、确认键永久 disabled，宿主也没有一行日志。现在写进
      // 同一个错误槽（保留原始 cause），UI 才显示得出可读原因。
      setPreview((prev) => prev && prev.versionId === record.versionId
        ? { ...prev, data: null, error: rollbackFailureText('error.rollbackPreview', cause, t) }
        : prev)
    })
  }

  const confirmRollback = () => {
    if (!preview) return
    setRollbackBusy(true)
    const payload = {
      sessionId,
      versionId: preview.versionId,
      scope: previewScope,
      ...(typeof preview.data?.previewToken === 'string' ? { previewToken: preview.data.previewToken } : {}),
    }
    callOp('rollback', payload).then((result) => {
      setRollbackBusy(false)
      if (!result || result.ok !== true) {
        const code = result?.error?.code ?? 'internal'
        const stale = ['preview-expired', 'file-conflict', 'version-invalid'].includes(code)
        setPreview((prev) => (prev
          ? { ...prev, data: stale ? prev.data : prev.data, error: stale ? null : rollbackFailureText('error.rollback', result?.error?.message ?? null, t), stale }
          : prev))
        return
      }
      setPreview(null)
      // 同上：读不到 versions 就兜底，而不是只在"完全没有投影"时兜底。
      if (!projected || !Array.isArray(projected.versions)) refresh()
      if (Array.isArray(restorePage.entries)) loadRestore({ offset: 0, limit: Math.max(20, restorePage.entries.length) })
      refreshGit()
    }).catch((cause) => {
      // 失败要**复位 busy**：否则确认键一直 disabled、预览停在「回退中…」。
      setRollbackBusy(false)
      setPreview((prev) => prev && { ...prev, error: rollbackFailureText('error.rollback', cause, t) })
    })
  }

  // ── 撤销删除：删除/回滚类读档点通过 unshadow 把移走的内容放回 ──
  // 宿主没有热重载接口（成功载荷带 reloadRequired/reread）：弹窗必须写明
  // “重新打开会话才看得到”，绝不假装立即生效。
  const [revertDel, setRevertDel] = useState(null)
  const requestRevertDelete = (record) => {
    if (record === null || record === undefined) return
    setRevertDel({ record, phase: 'confirm', error: null, result: null })
  }
  const confirmRevertDelete = () => {
    if (revertDel === null || revertDel.phase !== 'confirm') return
    setRevertDel((prev) => (prev ? { ...prev, phase: 'busy', error: null } : prev))
    callOp('unshadow', { sessionId, markerSeq: revertDel.record.boundarySeq }).then((result) => {
      if (!result || result.ok !== true) {
        const code = result?.error?.code ?? 'internal'
        const hostMsg = typeof result?.error?.message === 'string' && result.error.message !== '' ? result.error.message : null
        const text = hostMsg ?? opFailureText(code, null, t) ?? t('revert.failed')
        setRevertDel((prev) => (prev ? { ...prev, phase: 'confirm', error: text } : prev))
        return
      }
      setRevertDel((prev) => (prev ? { ...prev, phase: 'done', result: result.value ?? {} } : prev))
      // 磁盘上的遮蔽已中和，但宿主内存里的旧替换事件还在 ⇒ 隐藏计划仍会藏这一行。
      // 记进客户端账本（持久化），让「撤销删除」当场就把内容放回界面。
      markMarkerNeutralized(result.value?.markerId)
      // 成功一次就改变日志与读档点列表：和回退之后一样做一轮重读。
      if (!projected || !Array.isArray(projected.versions)) refresh()
    }).catch((cause) => {
      setRevertDel((prev) => (prev
        ? { ...prev, phase: 'confirm', error: opFailureText('network', null, t) ?? String(cause?.message ?? cause) }
        : prev))
    })
  }

  /**
   * issue #7:把历史版本写进会话标题的插件前缀清掉(ASCII `[id]` 与全角 `【id】` 都支持;
   * 服务端只走官方 `sessionTitle.rename`,**不写会话日志/消息**;无前缀的标题原样跳过 ⇒
   * 幂等:再点一次 restored=0)。
   * 失败要**可见**(ok:false 与网络异常都落到 error 状态),不做静默兜底。
   */
  const cleanTitles = () => {
    if (!window.confirm(t('title.cleanConfirm'))) return
    setTitleClean({ busy: true })
    callOp('restoreSessionTitles', {}).then((result) => {
      if (!result || result.ok !== true) {
        const code = result?.error?.code ?? 'internal'
        setTitleClean({ error: opFailureText(code, result?.error?.message ?? null, t) })
        return
      }
      const value = result.value ?? {}
      const count = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0)
      setTitleClean({ done: {
        scanned: count(value.scanned),
        restored: count(value.restored),
        skipped: count(value.skipped),
        failed: count(value.failed),
        // 未驻留会话:官方 rename 需要会话对象 ⇒ 打开该会话后再点一次即可清理
        pending: count(value.pending),
      } })
    }).catch((cause) => {
      // 网络/HTTP 失败同样可见(状态整体替换 ⇒ 按钮照旧可点,不留下永久禁用)
      setTitleClean({ error: opFailureText('internal', String(cause?.message ?? cause), t) })
    })
  }

  const initGit = () => {
    if (!window.confirm(t('timeline.gitInitConfirm'))) return
    setGitBusy(true)
    callOp('git/init', { sessionId }).then((result) => {
      setGitBusy(false)
      refreshGit()
    }).catch(() => {
      // 失败必须复位 busy（否则按钮永久 disabled）；状态重取（服务端护栏①可能拒了 init）。
      setGitBusy(false)
      refreshGit()
    })
  }

  // ---- windowed list (zero-dep) ----
  // Belt-and-braces: the server already filters host-side surface replacements
  // out of `/versions` (viewVersionIndex). An older cached wire could still
  // carry them, and they are NOT the user's changes, so never render them.
  // Unified list: restoreList entries (host-merged/sorted/paged) when available;
  // otherwise the old versions list — the page keeps working on hosts without
  // the op (and on the old test stubs).
  const unifiedList = Array.isArray(restorePage.entries)
    ? restorePage.entries.map((entry, index) => (entry?.source === 'checkpoint'
      ? {
          versionId: entry.versionId,
          boundarySeq: -(index + 1),
          createdAt: entry.createdAt,
          kind: 'preimage',
          markerText: '',
          messageCount: entry.messageCount ?? 0,
          turn: Number.isSafeInteger(entry.turn) ? entry.turn : null,
          fileCount: entry.fileCount ?? 0,
          hasFilePreimage: entry.hasFilePreimage === true,
          filesUnavailable: entry.filesUnavailable === true,
          pending: entry.pending === true,
          warnings: Array.isArray(entry.warnings) ? entry.warnings : [],
          preimage: true,
          jumpSeq: entry.boundarySeq,
        }
      : { ...entry, preimage: false }))
    : null
  const list = unifiedList ?? (versions ?? []).filter((record) => record?.kind !== 'replace')
  // Outline display list (flat when `tree` is absent; nested per the server forest).
  // Rows are COMPACT (ROW_H = two lines); an open detail block adds DETAIL_H per line.
  // ── P1 根因(2026-11-12 真机反馈「只渲染 4 条」)─────────────────────────────
  // `tree`(outline forest,lib/boundary-tree.js)是**整会话**算的:parent(C)= 覆盖 C 的
  // 那个边界。而读档点是**分页**列表(20/页),页内只带一部分边界 ⇒ 绝大多数行的 parent
  // 落在**未加载的页外**,`buildDisplayRows` 只从 `!isNested` 的根开始 emit
  //(`lib/client.js:3448`)⇒ 这些行既不渲染、也没有任何 chip 能到达 ⇒ 静默丢失
  // (真机:total 64、已加载 40、实际只渲染 4)。
  // 读档点是要"逐条看/逐条回"的清单,不是层级大纲 ⇒ 分页时**不套 forest**(扁平化),
  // 行数 = 已加载条数 = 顶部「已显示」;层级只在完整历史的大纲(versions 全量)上保留。
  const restoreMode = Array.isArray(restorePage.entries)
  const outlineTree = restoreMode ? null : tree
  // 搜索/类型过滤：只作用于读档点列表（已加载页），时间线大纲保持全量。
  const displayList = restoreMode
    ? filterRestoreEntries(list, { query: restoreQuery, kind: restoreKind, t })
    : list
  // 读档点列表:不套森林 + 不折叠静默档 ⇒ 每一条已加载的读档点都占一行(可回),
  // 与顶部「已显示」严格一致;时间线(全量大纲)保持原行为。
  const flatRows = buildDisplayRows({
    versions: displayList, digests, tree: outlineTree, expanded, detailOpen, t, collapseQuiet: !restoreMode, fullOf: (seq) => fullTexts.get(seq) ?? null,
  })
  // 骨架：读档点按轮次分组（默认展开一层，`closedTurns` 记显式收起的轮次）。
  const rows = restoreMode ? groupRestoreRowsByTurn(flatRows, { closed: closedTurns, t }) : flatRows
  // 0.4.148: 顶部总数用 host 的 total（不是当前页长度）；「已显示」才是本页行数。
  const totalCount = Array.isArray(restorePage.entries)
    ? (Number.isSafeInteger(restorePage.total) ? restorePage.total : list.length)
    : list.length
  const shownCount = displayList.length
  // 分支缩进配色：父边界已加载时取它在树上的层深（读档点扁平模式树为空 ⇒ 全部为 0）。
  const branchLevelOf = (record) => {
    if (!(tree instanceof Map) || !record) return 0
    let level = 0
    let cursor = Number.isSafeInteger(record.boundarySeq) ? tree.get(record.boundarySeq) : null
    while (cursor && cursor.parent !== null && level < 3) { level += 1; cursor = tree.get(cursor.parent) ?? null }
    return level
  }
  const toggleTurnGroup = (turn) => setClosedTurns((prev) => {
    const next = new Set(prev)
    if (next.has(turn)) next.delete(turn); else next.add(turn)
    return next
  })
  const toggleSelect = (versionId) => setSelectedIds((prev) => {
    const next = new Set(prev)
    if (typeof versionId !== 'string' || versionId === '') return next
    if (next.has(versionId)) next.delete(versionId); else next.add(versionId)
    return next
  })
  const selectedEntries = Array.isArray(restorePage.entries)
    ? restorePage.entries.filter((entry) => selectedIds instanceof Set && selectedIds.has(entry?.versionId))
    : []
  // 渲染卡死修复：带起始索引切片，渲染用索引算 top（原 `list.indexOf`
  // 是 O(N²)）。行高不再恒定（展开明细的行更高）⇒ top 与前缀和挂钩，
  // 仍然只渲染可见行。
  const offsets = new Array(rows.length)
  let totalHeight = 0
  for (let i = 0; i < rows.length; i += 1) {
    offsets[i] = totalHeight
    totalHeight += rows[i].height ?? ROW_H
  }
  // 白屏故障的第二道防线。**根治**在
  // `rowHeightOf` + 行模型唯一的 `push`（每个 kind 都有确定的有限高度，见
  // 那次故障的复现报告：真根因其实是 state updater 里的未绑定变量），所以这里
  // 理论上不可能命中；保留净化 + 夹紧只为防将来有人绕过 `push` 直接塞行。
  for (let i = 0; i < offsets.length; i++) {
    if (!Number.isFinite(offsets[i])) offsets[i] = i * ROW_H
  }
  const visibleStart = clampIndex(visibleFrom(rows, offsets, scrollTop), rows.length)
  const visibleEnd = Math.max(visibleStart, clampIndex(visibleTo(rows, offsets, scrollTop + 640), rows.length))
  const visible = rows.slice(visibleStart, visibleEnd)
  const collapseHint = collapseHintOf({ rows, offsets, scrollTop, viewportHeight: LIST_VIEWPORT_H })
  const rowKey = (row) => row.record?.versionId ?? (row.kind === 'turn-group' ? `turn:${row.turn}` : `${row.kind}:${row.seq}`)
  // Scroll anchoring: capture where the toggled row sits BEFORE the height change
  // and compensate afterwards (only when that row is above the viewport).
  const listRef = useRef(null)
  const anchorRef = useRef(null)
  const toggleWithAnchor = (row, apply) => {
    const index = row === null || row === undefined ? -1 : rows.findIndex((candidate) => rowKey(candidate) === rowKey(row))
    anchorRef.current = { offset: index >= 0 ? offsets[index] : 0, scrollTop, totalBefore: totalHeight }
    apply()
  }
  const toggle = (key) => {
    // BIND the row: the updater below runs during the NEXT RENDER (React invokes
    // state updaters in the render phase), so referencing an unbound name here
    // threw a ReferenceError inside render and took the whole host GUI down
    // (white-screen regression).
    const target = rows.find((row) => row.seq === key || row.record?.boundarySeq === key) ?? null
    toggleWithAnchor(target, () => setExpanded((prev) => {
      const next = new Map(prev instanceof Map ? prev : [])
      // Default is COLLAPSED, so "open" ⇒ 1 and "close" ⇒ `false` (an explicit
      // collapse, kept distinct from the default in the state).
      const open = target !== null && budgetOf(target.granted, 0) > 0
      next.set(key, open ? false : 1)
      return next
    }))
  }
  // 深层档：点一次「还有 N 层」把这一档的深度预算提到行模型算好的
  // 下一档（一次恰好放开一级；不是"一次全展开"）。收起走同一个 toggle（→ 0）。
  const deepen = (seq, next) => toggleWithAnchor(
    rows.find((row) => row.seq === seq) ?? null,
    () => setExpanded((prev) => {
      const map = new Map(prev instanceof Map ? prev : [])
      map.set(seq, Number.isInteger(next) && next > 0 ? next : budgetOf(map.get(seq)) + 1)
      return map
    }),
  )
  const toggleDetail = (seq) => {
    // 打开详情 ⇒ 先懒加载那一条边界的全量（只开不关；已加载不会再发请求）。
    if (!(detailOpen instanceof Map && detailOpen.get(seq) === true)) loadFullText(seq)
    toggleWithAnchor(
      rows.find((row) => row.record?.boundarySeq === seq) ?? null,
      () => setDetailOpen((prev) => {
        const next = new Map(prev instanceof Map ? prev : [])
        next.set(seq, next.get(seq) !== true)
        return next
      }),
    )
  }
  useEffect(() => {
    const anchor = anchorRef.current
    anchorRef.current = null
    if (anchor === null) return
    const next = anchoredScrollTop({ scrollTop: anchor.scrollTop, anchorOffset: anchor.offset, delta: totalHeight - anchor.totalBefore })
    if (next === anchor.scrollTop) return
    setScrollTop(next)
    if (listRef.current) listRef.current.scrollTop = next
  }, [totalHeight])
  // Always drop the anchor after the render settles: a toggle that changes NO
  // height (e.g. expanding a node whose children emit no row) must not leave a
  // stale anchor behind for the next toggle.
  useEffect(() => { anchorRef.current = null })
  const rounds = roundsOf(chatNodesRef.current, chatOrder)
  // R20/R24: the quiet changes, grouped into consecutive runs (≥2 folds into one
  // expandable line inside the bottom block).
  // 0.4.148: 底部两块的统计一律用**全量**数据，不拿分页页充当全量。
  // 全量 = projection/HTTP 的 versions；拿不到时才退回当前页。
  const fullVersions = Array.isArray(versions) && versions.length > 0 ? versions : list
  // 读档点模式下静默档已在列表里成行 ⇒ 底部「简单改动」块不再重复列一遍(否则同一条改动
  // 出现两处,而且那块只列不可回)。时间线模式保持原样。
  const quietRuns = restoreMode ? [] : quietRunsOf(fullVersions, digests)
  const toggleRun = (key) => setOpenRuns((prev) => {
    const next = new Map(prev instanceof Map ? prev : [])
    next.set(key, next.get(key) !== true)
    return next
  })
  // R22: the quiet rows' action is pure navigation to the newest live message.
  const jumpLatest = () => {
    const seq = latestSeqOf(chatNodesRef.current, chatOrder)
    if (typeof seq === 'number') jump(seq)
  }
  // R31: the 「现在的路」 start line (summary if any, else the verbatim text).
  const pathStart = pathStartOf(fullVersions, digests)

  // Same view-area height trap as the fork list (see bindListHeight).
  useEffect(() => {
    if (list.length === 0) return undefined
    return bindListHeight(document.querySelector('.dsh-rt-view .dsh-rt-timeline-list'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list.length])

  return createElement('div', { className: 'dsh-rt-view' }, [
    createElement('div', { key: 'head', className: 'dsh-rt-timeline-head' }, [
      createElement('span', { key: 'title', className: 'dsh-rt-timeline-title' }, t('timeline.title')),
      // 会话铭牌：所有界面统一展示会话标识，沟通任务用
      sessionId && createElement('code', { key: 'badge', className: 'dsh-rt-fork-badge-code', title: t('badge.hint') }, `[${badge}]`),
      createElement('button', {
        key: 'audit',
        type: 'button',
        className: 'dsh-rt-chip',
        onClick: () => setAuditOpen(true),
        title: t('audit.title'),
      }, t('audit.open')),
      createElement('button', {
        key: 'files',
        type: 'button',
        className: 'dsh-rt-chip',
        onClick: () => setFilesOpen(true),
        title: t('files.title'),
      }, t('files.open')),
      createElement('button', {
        key: 'refresh',
        type: 'button',
        className: 'dsh-rt-chip',
        onClick: refresh,
      }, t('timeline.refresh')),
    ]),

    // 概念解释：常驻一句，说清「版本是什么 + 能拿它做什么」（空态也有）。
    // 页首说明（固定，不随虚拟滚动消失）：这是什么 + 共几次 + 顺序提示
    createElement('div', { key: 'intro', className: 'dsh-rt-view-intro' }, [
      createElement('span', { key: 'what', className: 'dsh-rt-intro-what' }, t('timeline.intro', { total: totalCount, shown: shownCount })),
      createElement('span', { key: 'order', className: 'dsh-rt-intro-order' },
        t(Array.isArray(restorePage.entries) ? 'restore.orderHint' : 'timeline.orderHint')),
    ]),

    // 读档点工具条：搜索（轮次/关键词）+ 类型过滤 + 多选导出（只读）。
    restoreMode && createElement('div', { key: 'restore-tools', className: 'dsh-rt-restore-tools' }, [
      createElement('input', {
        key: 'search',
        type: 'search',
        className: 'dsh-rt-search',
        value: restoreQuery,
        placeholder: t('restore.searchPlaceholder'),
        'aria-label': t('restore.searchPlaceholder'),
        onChange: (event) => setRestoreQuery(event.target.value),
      }),
      createElement('select', {
        key: 'kind',
        className: 'dsh-rt-filter',
        value: restoreKind,
        'aria-label': t('restore.kindAll'),
        onChange: (event) => setRestoreKind(event.target.value),
      }, [
        createElement('option', { key: 'all', value: 'all' }, t('restore.kindAll')),
        ...['edit', 'recall', 'delete', 'regenerate', 'restore', 'compaction'].map((kind) => createElement('option', { key: kind, value: kind }, kindLabel(kind, t))),

      ].filter(Boolean)),
      createElement('span', { key: 'count', className: 'dsh-rt-filter-count' }, `${displayList.length}/${list.length}`),
      createElement('button', {
        key: 'select-all',
        type: 'button',
        className: 'dsh-rt-chip',
        onClick: () => setSelectedIds((prev) => {
          const next = new Set(prev)
          const visibleIds = displayList.map((entry) => entry?.versionId).filter((id) => typeof id === 'string')
          const allSelected = visibleIds.length > 0 && visibleIds.every((id) => next.has(id))
          for (const id of visibleIds) { if (allSelected) next.delete(id); else next.add(id) }
          return next
        }),
      }, t('restore.selectAll')),
      createElement('select', {
        key: 'format',
        className: 'dsh-rt-filter',
        value: exportFormat,
        'aria-label': t('restore.export'),
        onChange: (event) => setExportFormat(event.target.value === 'md' ? 'md' : 'json'),
      }, [
        createElement('option', { key: 'json', value: 'json' }, 'JSON'),
        createElement('option', { key: 'md', value: 'md' }, 'Markdown'),
      ]),
      createElement('button', {
        key: 'export-selected',
        type: 'button',
        className: 'dsh-rt-chip dsh-rt-chip-danger',
        disabled: selectedEntries.length === 0,
        onClick: exportSelected,
      }, t('restore.exportSelected', { count: selectedEntries.length })),
    ]),

    // issue #7:标题旧前缀清理(一次性维护动作)。入口放读档点页顶部,结果/失败都在原地可见。
    createElement('div', { key: 'title-clean', className: 'dsh-rt-title-clean' }, [
      createElement('button', {
        key: 'clean',
        type: 'button',
        className: 'dsh-rt-chip dsh-rt-title-clean-btn',
        disabled: titleClean?.busy === true,
        onClick: cleanTitles,
        title: t('title.cleanHint'),
      }, titleClean?.busy === true ? t('title.cleaning') : t('title.clean')),
      titleClean?.done !== undefined && createElement('span', { key: 'result', className: 'dsh-rt-title-clean-result' },
        t('title.cleanDone', {
          scanned: titleClean.done.scanned,
          restored: titleClean.done.restored,
          skipped: titleClean.done.skipped,
        })
        + (titleClean.done.failed > 0 ? t('title.cleanFailedCount', { failed: titleClean.done.failed }) : '')
        + (titleClean.done.pending > 0 ? t('title.cleanPending', { pending: titleClean.done.pending }) : '')),
      titleClean?.error !== undefined && createElement('span', { key: 'error', className: 'dsh-rt-error dsh-rt-title-clean-error' },
        t('title.cleanError', { message: titleClean.error })),
    ]),

    restorePage.unavailable === true && createElement('div', { key: 'host-old', className: 'dsh-rt-error dsh-rt-host-old' }, t('restore.hostTooOld')),

    doctor && doctor.enabled && doctor.markerCount > 0 && createElement('div', { key: 'doctor', className: 'dsh-rt-timeline-git dsh-rt-doctor' }, [
      createElement('span', { key: 'text', className: 'dsh-rt-timeline-git-text' }, t('timeline.doctorWarn', { count: doctor.markerCount })),
    ]),

    // 渲染门（0.4.135 特性② 判空放行）：拿到 /git/status 的答复就渲染这一行
    // （含 `value:null` = 非仓）；无 headHash ⇒ 一键 init 按钮；没拿到答复
    // （config.git=false / 请求失败）⇒ 整行不渲染。
    git !== undefined && createElement('div', { key: 'git', className: 'dsh-rt-timeline-git' }, [
      git && git.headHash
        ? [
            createElement('span', { key: 'r', className: 'dsh-rt-timeline-git-text' }, `${t('timeline.gitRepo')} · ${t('timeline.gitHead', { hash: git.headHash.slice(0, 8) })}${git.dirty ? ` · ${t('timeline.gitDirty')}` : ''}`),
          ]
        : createElement('button', {
            key: 'init',
            type: 'button',
            className: 'dsh-rt-chip',
            disabled: gitBusy,
            onClick: initGit,
            title: t('timeline.gitInitDesc'),
          }, t('timeline.gitInit')),
    ]),

    // Host-side surface replacements are filtered out of the list; say how many
    // instead of hiding them silently (and never mix them with user changes).
    hostReplacements > 0 && createElement('div', { key: 'hostnote', className: 'dsh-rt-host-note' }, t('host.replacements', { count: hostReplacements })),

    error !== null && createElement('div', { key: 'error', className: 'dsh-rt-error' }, error),
    loading && createElement('div', { key: 'loading', className: 'dsh-rt-timeline-empty' }, t('timeline.loading')),
    !loading && list.length === 0 && createElement('div', { key: 'empty', className: 'dsh-rt-timeline-empty' }, t('timeline.empty')),
    // 搜索空态（读档点模式且已加载但过滤后为空）。
    !loading && restoreMode && list.length > 0 && displayList.length === 0 && createElement('div', { key: 'empty-filtered', className: 'dsh-rt-timeline-empty dsh-rt-empty-filtered' }, t('restore.emptyFiltered')),

    rows.length > 0 && createElement('div', {
      key: 'list',
      ref: listRef,
      className: 'dsh-rt-timeline-list',
      onScroll: (event) => setScrollTop(event.target.scrollTop),
    }, [
      // 悬浮收起条：sticky + height:0 ⇒ 不进流、不改 scrollHeight（不用滚到底部）
      createElement(CollapseHint, {
        key: 'collapse-hint',
        hint: collapseHint,
        t,
        onToggle: (seq) => toggle(seq),
      }),
      createElement('div', { key: 'spacer', style: { height: `${totalHeight}px`, position: 'relative' } }, [
        visible.map((row, i) => createElement(CheckpointRow, {
          key: rowKey(row),
          row,
          t,
          top: offsets[visibleStart + i],
          onToggle: toggle,
          onToggleDepth: deepen,
          onToggleDetail: toggleDetail,
          fullText: row.record === undefined ? null : fullTexts.get(row.record.boundarySeq) ?? null,
          onRevertDelete: row.record === undefined ? () => {} : () => requestRevertDelete(row.record),
          onPreview: row.record === undefined
            ? () => {}
            : () => requestPreview(row.record),
          onJump: row.record === undefined
            ? () => {}
            : () => (row.record.preimage === true ? jump(row.record.jumpSeq) : jumpRow(row)),
          onExport: row.record === undefined ? () => {} : () => exportRestoreEntry(row.record),
          onToggleGroup: toggleTurnGroup,
          selectable: restoreMode && row.record !== undefined,
          selected: row.record !== undefined && selectedIds instanceof Set && selectedIds.has(row.record.versionId),
          onSelect: toggleSelect,
          branchLevel: branchLevelOf(row.record),
        })),
      ]),
    ]),

    // 分页：首屏 20 条；「加载更多」向 host 再要一页（limit 递增，服务端按轮次/时间合并）。
    restorePage.hasMore === true && createElement('div', { key: 'more', className: 'dsh-rt-ck-more' }, [
      createElement('button', {
        key: 'load',
        type: 'button',
        className: 'dsh-rt-chip',
        disabled: restorePage.loading === true,
        onClick: () => loadRestore({ offset: Array.isArray(restorePage.entries) ? restorePage.entries.length : 0, limit: 20, append: true }),
      }, restorePage.loading === true ? t('timeline.loading') : t('restore.loadMore')),
    ]),

    // 最下方「现在的路」：默认折叠，展开后按轮次列对话文字（仅活路可跳）。
    // 最下方两块：简单改动（R20 默认折叠）+ 现在的路（我们自己的轮次列表，R30）。
    createElement(QuietBlock, {
      key: 'quiet',
      t,
      runs: quietRuns,
      open: quietOpen,
      onToggle: () => setQuietOpen((open) => !open),
      openRuns,
      onToggleRun: toggleRun,
      onJumpLatest: jumpLatest,
    }),
    createElement(CurrentPathBlock, {
      key: 'path',
      t,
      rounds,
      start: pathStart,
      open: pathOpen,
      // 0.4.148: 快照未加载 ⇒ null（界面显示"对话尚未加载"），不再静默印 0。
      messages: chatNodesRef.current instanceof Map ? chatNodesRef.current.size : null,
      onToggle: () => setPathOpen((open) => !open),
      onJump: (seq) => jump(seq),
    }),

    auditOpen && createElement(AuditDialog, {
      key: 'audit-dialog',
      sessionId,
      t,
      onClose: () => setAuditOpen(false),
    }),

    filesOpen && createElement(FilesDialog, {
      key: 'files-dialog',
      sessionId,
      t,
      onClose: () => setFilesOpen(false),
    }),

    preview && createElement(PreviewBox, {
      key: 'preview',
      preview,
      scope: previewScope,
      setScope: setPreviewScope,
      busy: rollbackBusy,
      hasFilePreimage: preview.hasFilePreimage !== false,
      pending: preview.pending === true,
      stale: preview.stale === true,
      t,
      onRepreview: () => requestPreview(preview.record),
      onConfirm: confirmRollback,
      onCancel: () => setPreview(null),
    }),

    revertDel !== null && createElement(RevertDeleteBox, {
      key: 'revert-delete',
      state: revertDel,
      t,
      onConfirm: confirmRevertDelete,
      onCancel: () => setRevertDel(null),
    }),
  ])
}

/**
 * Dispatch one display row to the right renderer.
 *
 * Level colours (host alias tokens → both themes give their own values):
 *   L1 `--dsw-alias-label-secondary` (slate grey-blue) · L2
 *   `--dsw-alias-state-warning-primary` (amber) · L3
 *   `--dsw-alias-state-info-primary` (teal) · current path
 *   `--dsw-alias-state-success-primary` (green).
 *
 * Quiet changes never reach this dispatcher (R20: they have no main-timeline
 * row); its `fallback` branch covers boundaries with no digest content.
 */
/**
 * The target of ONE row's 「跳转」: the message the entry corresponds to TODAY
 * (② 现在这条, from the read side) when known, else the boundary seq itself.
 * Pure so the model can be asserted without mounting the view.
 */
function jumpTargetOf(row) {
  const nowSeq = row?.now?.seq
  return Number.isSafeInteger(nowSeq) ? nowSeq : row?.record?.boundarySeq
}

function CheckpointRow({ row, t, top, onToggle, onToggleDepth, onToggleDetail, onPreview, onJump, onExport, onToggleGroup = () => {}, selectable = false, selected = false, onSelect = () => {}, onRevertDelete = () => {}, fullText = null }) {
  const level = Number.isInteger(row.level) ? row.level : 0
  const levelClass = levelClassOf(level)
  const currentClass = row.current ? ' dsh-rt-current' : ''
  const branchDepth = Number.isInteger(row.branchLevel) && row.branchLevel > 0 ? Math.min(row.branchLevel, 3) : 0
  const branchClass = branchDepth > 0 ? ` dsh-rt-branch dsh-rt-branch-${branchDepth}` : ''
  const style = { top: `${top}px`, paddingLeft: indentOf(level + branchDepth) }
  const guide = guideSpans(level)
  if (row.kind === 'turn-group') {
    // 轮次骨架：同轮的多条改动嵌套在一条轮次行下（默认展开一层，点标题收起）。
    return createElement('div', { className: 'dsh-rt-turn-group', style: { top: `${top}px` } }, [
      createElement('button', {
        key: 'toggle',
        type: 'button',
        className: 'dsh-rt-turn-head',
        'aria-expanded': row.open === true,
        onClick: () => onToggleGroup(row.turn),
      }, `${row.open === true ? '\u25be' : '\u25b8'} ${t('restore.groupTurn', { turn: row.turn, count: row.count })}`),
    ])
  }
  if (row.kind === 'collapsed') {
    return createElement('div', { className: `dsh-rt-tree-toggle${levelClass}${currentClass}`, style }, [
      ...guide,
      createElement('button', { type: 'button', className: 'dsh-rt-chip dsh-rt-tree-btn', onClick: () => onToggle(row.seq) },
        `\u2514\u2500 \u25b8 ${t('tree.changes', { count: Math.max(1, row.count) })}`),
    ])
  }
  if (row.kind === 'expanded') {
    return createElement('div', { className: `dsh-rt-tree-toggle${levelClass}${currentClass}`, style }, [
      ...guide,
      createElement('button', { type: 'button', className: 'dsh-rt-chip dsh-rt-tree-btn', onClick: () => onToggle(row.seq) },
        `\u2514\u2500 \u25be ${t('tree.collapse')}`),
    ])
  }
  if (row.kind === 'depth') {
    // NOT a dead end any more: clicking grants this node one more level.
    return createElement('div', { className: `dsh-rt-tree-toggle dsh-rt-tree-depth${levelClass}${currentClass}`, style }, [
      ...guide,
      createElement('button', {
        type: 'button',
        className: 'dsh-rt-chip dsh-rt-tree-btn',
        title: t('tree.deepen'),
        onClick: () => onToggleDepth(row.seq, row.next),
      }, `\u2514\u2500 \u25b8 ${t('tree.moreLevels', { count: Math.max(1, row.remaining) })}`),
    ])
  }
  if (row.kind === 'fallback') {
    // No digest content for this boundary (old artifact, or the artifact read
    // failed): plain text, NEVER a blank/placeholder row. Quiet changes never
    // reach here — they have no main-timeline row at all (R20).
    const plainTurn = roundOf(row.record?.turn)
    const plainFiles = row.record?.hasFilePreimage === true || (row.record?.preimage === true && (row.record?.fileCount ?? 0) > 0)
    return createElement('div', { className: `dsh-rt-version dsh-rt-plain${levelClass}${currentClass}${branchClass}`, style }, [
      ...guide,
      createElement('span', { className: `dsh-rt-version-kind dsh-rt-version-kind-${row.record.kind}`, title: kindLabel(row.record.kind, t) }, KIND_ICONS[row.record.kind] ?? '\u2022'),
      createElement('div', { key: 'body', className: 'dsh-rt-version-body' }, [
        createElement('div', { key: 'line1', className: 'dsh-rt-version-line' }, [
          createElement('span', { key: 'kind', className: 'dsh-rt-version-kind-label' }, kindLabel(row.record.kind, t)),
          plainTurn === null
            ? null
            : [line1Separator('sep-round'), createElement('span', { key: 'round', className: 'dsh-rt-version-round' }, t('timeline.round', { n: plainTurn }))],
          createElement('span', { key: 'time', className: 'dsh-rt-version-time' }, timeLabel(row.record.createdAt)),
          createElement('span', { key: 'note', className: 'dsh-rt-plain-note' },
            row.record.preimage === true
              ? t('restore.preimageLine', { count: row.record.fileCount ?? 0 })
              : t('timeline.messages', { count: row.record.messageCount })),
          row.record.pending === true
            ? createElement('span', { key: 'pending', className: 'dsh-rt-pending', title: t('restore.pendingHint') }, t('checkpoint.pending'))
            : null,
          plainFiles
            ? createElement('span', { key: 'files', className: 'dsh-rt-file-mark', title: t('restore.fileMarkHint') }, t('restore.fileMark'))
            : null,
        ]),
      ]),
      createElement('span', { key: 'actions', className: 'dsh-rt-version-actions' }, [
        selectable ? createElement('input', {
          key: 'select',
          type: 'checkbox',
          className: 'dsh-rt-select-box',
          title: t('restore.export'),
          'aria-label': t('restore.export'),
          checked: selected === true,
          onChange: () => onSelect(row.record?.versionId),
        }) : null,
        // 每行不再有「回到会话」入口（纯导航，逐行重复没有意义）；
        // 回档入口不隐藏。
        (row.record.kind === 'delete' || row.record.kind === 'recall')
          ? createElement('button', { key: 'revert', type: 'button', className: 'dsh-rt-chip', title: t('revert.chipHint'), onClick: onRevertDelete }, t('revert.chip'))
          : null,
        createElement('button', { key: 'restore', type: 'button', className: 'dsh-rt-chip dsh-rt-chip-danger', onClick: onPreview }, t('restore.rollback')),
        createElement('button', { key: 'export', type: 'button', className: 'dsh-rt-chip', onClick: onExport }, t('restore.export')),
      ]),
    ])
  }
  return createElement(VersionRow, {
    record: row.record,
    t,
    top,
    level,
    current: row.current === true,
    nested: level > 0,
    branchLevel: row.branchLevel ?? 0,
    selectable,
    selected,
    onSelect,
    what: row.digest?.what ?? null,
    summary: row.digest?.summary,
    summaryCalled: row.digest?.called === true,
    discardedCount: row.discardedCount,
    turn: row.turn,
    now: row.now ?? null,
    detailOpen: row.detailOpen === true,
    onToggleDetail,
    fullText,
    onRevertDelete,
    onPreview,
    onJump,
    onExport,
  })
}
/**
 * R21/R22 \u2014 ONE quiet/simple change inside the bottom block.
 *
 * PLAIN TEXT ONLY: no discarded-quote block, no \u3010\u6458\u8981\u3011 element, no artifact
 * line, and NO "artifacts only" rollback. Its single action is PURE NAVIGATION
 * to the newest live message (R22) \u2014 it never calls `callOp('rollback')`.
 */
/**
 * 展开层内的悬浮收起入口（视图层的第三处，见 `collapseHintOf`）。
 *
 * 它是一个**浮层**：绝对定位、不参与行高/前缀和（虚拟化靠 offsets，任何进流的
 * 元素都会重蹈白屏的覆辙）。`hint === null` 时渲染 null。
 */
function CollapseHint({ hint, t, onToggle }) {
  if (hint === null || hint === undefined) return null
  return createElement('div', { className: 'dsh-rt-collapse-hint' }, [
    createElement('button', {
      key: 'collapse',
      type: 'button',
      className: 'dsh-rt-chip dsh-rt-collapse-hint-btn',
      title: t('timeline.collapseHintTitle'),
      'aria-label': t('timeline.collapseHintTitle'),
      onClick: () => onToggle(hint.seq),
    }, t('timeline.collapseHint', { label: hint.label })),
  ])
}

function QuietRow({ record, t, onJumpLatest }) {
  return createElement('div', { className: 'dsh-rt-quiet-row' }, [
    createElement('span', { key: 'text', className: 'dsh-rt-plain-text' },
      `${kindLabel(record.kind, t)} \u00b7 ${timeLabel(record.createdAt)}${t('quiet.note')}`),
    createElement('button', { key: 'jump-latest', type: 'button', className: 'dsh-rt-chip', onClick: onJumpLatest }, t('quiet.jumpLatest')),
  ])
}

/**
 * R24 \u2014 a run of \u22652 CONSECUTIVE quiet changes collapsed into ONE plain-text
 * line. It is expandable (`\u25b8 \u5c55\u5f00`): the individual changes are still reachable,
 * they are only folded. Runs of length 1 never use this component.
 */
function QuietRunRow({ t, run, open, onToggleRun, onJumpLatest }) {
  return createElement('div', { className: 'dsh-rt-quiet-run' }, [
    createElement('div', { key: 'head', className: 'dsh-rt-quiet-run-head' }, [
      createElement('span', { key: 'text', className: 'dsh-rt-plain-text' },
        `${t('quiet.merged', { count: run.length })}${t('quiet.note')}`),
      createElement('button', { key: 'toggle', type: 'button', className: 'dsh-rt-chip dsh-rt-quiet-btn', 'aria-expanded': open === true, onClick: onToggleRun }, t('quiet.expand')),
    ]),
    open === true && createElement('div', { key: 'items', className: 'dsh-rt-quiet-run-list' }, run.map((record) => createElement(QuietRow, {
      key: record.versionId,
      record,
      t,
      onJumpLatest,
    }))),
  ])
}

/**
 * R20 \u2014 the bottom block collecting the quiet/simple changes so they never take
 * a main-timeline row. COLLAPSED by default (not persisted). Expanding the block
 * shows the changes one by one (R24: consecutive runs of \u22652 fold into one
 * expandable line; a lone change is listed directly).
 */
function QuietBlock({ t, runs, open, onToggle, openRuns, onToggleRun, onJumpLatest }) {
  const items = Array.isArray(runs) ? runs : []
  const total = items.reduce((sum, run) => sum + run.length, 0)
  if (total === 0) return null
  const expanded = openRuns instanceof Map ? openRuns : new Map()
  return createElement('div', { className: 'dsh-rt-quiet-block' }, [
    createElement('button', { key: 'head', type: 'button', className: 'dsh-rt-quiet-head', 'aria-expanded': open === true, onClick: onToggle },
      `${open === true ? '\u25be' : '\u25b8'} ${t('quiet.blockTitle', { count: total })}${t('quiet.note')}`),
    open === true && createElement('div', { key: 'list', className: 'dsh-rt-quiet-list' }, items.map((run) => (run.length >= 2
      ? createElement(QuietRunRow, {
          key: `quiet:${run[0].boundarySeq}`,
          t,
          run,
          open: expanded.get(`quiet:${run[0].boundarySeq}`) === true,
          onToggleRun: () => onToggleRun(`quiet:${run[0].boundarySeq}`),
          onJumpLatest,
        })
      : createElement(QuietRow, { key: run[0].versionId, record: run[0], t, onJumpLatest })))),
  ])
}

/**
 * \u300c\u73b0\u5728\u7684\u8def\u300d\u2014 a fixed text block at the bottom: one line per round of the LIVE
 * derived surface (`第 N 轮 ·「你问的…」→「助手答的…」`). Only these rows are
 * jumpable (discarded nodes are not in the derived surface, so they cannot be
 * located in the conversation — they stay reachable through the outline rows).
 */
function CurrentPathBlock({ t, rounds, open, onToggle, onJump, messages, start }) {
  const items = Array.isArray(rounds) ? rounds : []
  // R31 — the start line is ALWAYS visible (it is the block's default reading):
  // the AI summary when there is one, else the verbatim continuation text, else
  // the honest message count. Never a placeholder, never blank.
  const startSummary = typeof start?.summary === 'string' && start.summary.trim() !== '' ? start.summary : null
  const startText = typeof start?.text === 'string' && start.text.trim() !== '' ? start.text : null
  const startLine = start === null || start === undefined
    ? null
    : createElement('div', { key: 'start', className: 'dsh-rt-path-start' }, [
        createElement('span', { key: 'tag', className: 'dsh-rt-path-start-tag' }, t('path.start')),
        startSummary !== null
          ? createElement('span', { key: 'summary', className: 'dsh-rt-path-start-summary' }, [
              createElement('span', { key: 'tag', className: 'dsh-rt-what-summary-tag' }, t('what.summaryTag')),
              createElement('span', { key: 'text', className: 'dsh-rt-path-start-summary-text' }, startSummary),
            ])
          : (startText !== null
              ? createElement('span', { key: 'text', className: 'dsh-rt-path-start-text' }, startText)
              : createElement('span', { key: 'counts', className: 'dsh-rt-path-start-counts' }, t('timeline.messages', { count: Number(start.count) || 0 }))),
      ])
  return createElement('div', { className: 'dsh-rt-path' }, [
    startLine,
    // Default COLLAPSED (never persisted): one clickable header line only.
    createElement('button', {
      key: 'head',
      type: 'button',
      className: 'dsh-rt-path-head',
      'aria-expanded': open === true,
      onClick: onToggle,
    }, `${open === true ? '▾' : '▸'} ${messages === null || messages === undefined
      ? t('path.headerLoading', { title: t('path.title') })
      : t('path.header', { title: t('path.title'), messages, rounds: items.length })}`),
    open === true && items.length > 0 && createElement('div', { key: 'list', className: 'dsh-rt-path-list' }, items.map((round) => createElement('button', {
      key: round.seq ?? round.n,
      type: 'button',
      className: 'dsh-rt-path-row',
      onClick: () => onJump(round.seq),
    }, [
      createElement('span', { key: 'n', className: 'dsh-rt-path-n' }, t('path.round', { n: round.n })),
      createElement('span', { key: 'q', className: 'dsh-rt-path-q' }, `「${round.question}」`),
      createElement('span', { key: 'arrow', className: 'dsh-rt-path-arrow' }, '→'),
      createElement('span', { key: 'a', className: 'dsh-rt-path-a' }, `「${round.answer}」`),
    ]))),
    open === true && items.length === 0 && createElement('div', { key: 'empty', className: 'dsh-rt-path-empty' }, t('path.empty')),
  ])
}

/**
 * One checkpoint row (uniform height for the windowed list).
 *
 * Readability contract: the row must say WHAT CHANGED, not just when/counts.
 * `what` (the boundary digest, fetched from the plugin artifact) supplies the
 * verbatim old excerpt; `summary` is the OPTIONAL LLM paraphrase and is a
 * SEPARATE element (never merged with the verbatim quote). `what.artifacts`
 * absent ⇒ the artifact line does not render at all (never 0/0/0).
 * Nested rows (level > 0, dead heads) suppress 「延续」 — those paths have none.
 */
/**
 * One checkpoint row — COMPACT TWO LINES by default, details on demand.
 *
 * Default (60px, the user's "默认别太高"):
 *   line 1  动作(人话) · 时间 · 丢弃 N 条
 *   line 2  ONE content line: the first readable quote, else the compacted
 *           notice / 「另有 M 条」 / the artifact line, else the plain why line
 *
 * The remaining quotes, the 【摘要】 summary, the continuation and the artifact
 * detail are NOT dropped — they are one click away behind the ▸明细 chip, which
 * grows THIS row by `detailLines × DETAIL_H`. `buildDisplayRows` reserves the
 * same height from the same line list, so `overflow:hidden` never eats content
 * (that was the 60px regression).
 *
 * `what` may be absent (old boundary): the row still shows two lines, never blank.
 */
function VersionRow({ record, top, t, level = 0, current = false, nested = false, branchLevel = 0, selectable = false, selected = false, onSelect = () => {}, what, summary, summaryCalled, discardedCount, turn = null, now = null, detailOpen = false, fullText = null, onToggleDetail, onPreview, onJump, onExport = () => {}, onRevertDelete = () => {} }) {
  const summaryText = summaryCalled === true && typeof summary === 'string' && summary.trim() !== '' ? summary : null
  const artifacts = artifactsLabel(what?.artifacts, t)
  const hasWhat = what !== null && what !== undefined
  const compaction = record.kind === 'compaction' || what?.op === 'compaction'
  const filePreimage = record.hasFilePreimage === true || (Array.isArray(record.touchedFiles) && record.touchedFiles.length > 0)
  const { lines, replacedTotal } = hasWhat
    ? whatLineList(what, summaryText, { suppressContinue: nested, artifacts, compaction, now, kind: record.kind })
    : { lines: [], replacedTotal: 0 }
  // No digest at all ⇒ the verbatim marker text (or the plain "why") IS this
  // row's content line; a boundary never renders as a blank row.
  const contentLines = lines.length > 0
    ? lines
    : [{
        kind: 'text',
        key: 'text',
        text: record.markerText
          ? (record.markerText.length > 120 ? `${record.markerText.slice(0, 120)}…` : record.markerText)
          : whyLabel(record.kind, t),
      }]
  // 0.4.145 定稿：默认折叠 = 摘要截断（行内只读摘要）；点「›」展开才显示完整
  // 「原来输入 / 新输入」对照（被截断的行以 full:<key> 追加进明细）。
  const compactSource = contentLines.slice(0, SHOWN_CONTENT_LINES)
  const compactLines = compactSource.map(clippedLine)
  const detailLines = [
    ...contentLines.slice(SHOWN_CONTENT_LINES),
    ...compactSource
      .filter((line) => clippedLine(line) !== line)
      .map((line) => ({ ...line, key: `full:${line.key ?? 'line'}` })),
  ]
  const impactCount = Number.isInteger(discardedCount) ? discardedCount : replacedTotal
  const levelClass = levelClassOf(level)
  const currentClass = current ? ' dsh-rt-current' : ''
  // Same function as the row model (single source): both sides derive the height
  // from the same line list, and neither can produce a non-finite value.
  const split = detailOpen === true ? detailSplitOf(contentLines, fullText) : null
  const rowHeight = rowHeightOf({
    kind: 'row',
    detailOpen: detailOpen === true,
    detailCount: detailLines.length,
    contentCount: contentLines.length,
    detailKept: split === null ? detailLines.length : split.kept,
    detailBoxH: split === null ? null : split.boxH,
  })
  const branchDepth = Number.isInteger(branchLevel) && branchLevel > 0 ? Math.min(branchLevel, 3) : 0
  const branchClass = branchDepth > 0 ? ` dsh-rt-branch dsh-rt-branch-${branchDepth}` : ''
  return createElement('div', { className: `dsh-rt-version${levelClass}${currentClass}${branchClass}`, style: { top: `${top}px`, height: `${rowHeight}px`, paddingLeft: indentOf(level + branchDepth) } }, [
    // 逐级引导线：每一级一枚 `│ `（CSS 画成该级配色的细色条）——层级不靠量像素，
    // 复制成纯文本也仍然是 `│ │ │ …`。
    ...guideSpans(level),
    createElement('span', { key: 'kind', className: `dsh-rt-version-kind dsh-rt-version-kind-${record.kind}`, title: kindLabel(record.kind, t) }, KIND_ICONS[record.kind] ?? '•'),
    createElement('div', { key: 'body', className: 'dsh-rt-version-body' }, [
      // 行首：动作 · 第 N 轮 · 时间 ·（换掉了 N 条 | 无摘要时的原始消息数）
      // 轮次从日志推（边界事件所在 turn，取不到就**整段省略**，不显示"第 ? 轮"）；
      // 分隔符用可见的 `·`，这样复制出来的纯文本也读得通。
      createElement('div', { key: 'line1', className: 'dsh-rt-version-line' }, [
        createElement('span', { key: 'kind', className: 'dsh-rt-version-kind-label' }, kindLabel(record.kind, t)),
        // 轮次拿不到时**连分隔符一起省**（不留一个孤零零的 ·）
        roundOf(turn) === null
          ? null
          : [
              line1Separator('sep-round'),
              createElement('span', { key: 'round', className: 'dsh-rt-version-round' }, t('timeline.round', { n: roundOf(turn) })),
            ],
        line1Separator('sep-time'),
        createElement('span', { key: 'time', className: 'dsh-rt-version-time' }, timeLabel(typeof what?.at === 'number' ? what.at : record.createdAt)),
        impactCount > 0
          ? [
              line1Separator('sep-count'),
              createElement('span', { key: 'count', className: 'dsh-rt-version-count' }, t('what.countShort', { count: impactCount })),
            ]
          : (hasWhat ? null : [
              line1Separator('sep-msgs'),
              createElement('span', { key: 'msgs', className: 'dsh-rt-version-msgs' }, t('timeline.messages', { count: record.messageCount })),
            ]),
        record.pending === true
          ? createElement('span', { key: 'pending', className: 'dsh-rt-pending', title: t('restore.pendingHint') }, t('checkpoint.pending'))
          : null,
        filePreimage
          ? createElement('span', { key: 'files', className: 'dsh-rt-file-mark', title: t('restore.fileMarkHint') }, t('restore.fileMark'))
          : null,
      ]),
      // 第 2..3 行：② 现在这条 → ③ 原来的内容（压缩行仍只有一条归属说明）
      compactLines.map((line) => whatLineElement(line, t, { onJump })),
      // 展开态：其余明细行（引文 2..3 / 另有 M 条 / 【摘要】 / 延续 / 产物明细）
      detailOpen === true && detailLines.length > 0
        ? (split !== null && split.boxH !== null
          ? [
              ...detailLines.filter((line) => line.kind !== 'old' && line.kind !== 'more').map((line) => whatLineElement(line, t, { onJump })),
              fullTextBoxElement(fullText, split.boxH, t),
            ]
          : detailLines.map((line) => whatLineElement(line, t, { onJump })))
        : null,
    ]),
    // 明细的唯一入口：行尾的「›」（原来的「▸ 明细」chip 已并入它 —— 一行里
    // 不再挤两个同义入口）。detailLines > 0 才出现，避免死入口。
    detailLines.length > 0
      ? createElement('button', {
          key: 'open',
          type: 'button',
          className: 'dsh-rt-row-open',
          title: t('timeline.openEntry'),
          'aria-label': t('timeline.openEntry'),
          'aria-expanded': detailOpen === true,
          onClick: () => onToggleDetail(record.boundarySeq),
        }, '\u203a')
      : null,
    // 行尾固定动作（顺序固定）：回档（预览→确认）→ 导出（只读）。
    // 每行重复的「回到会话」纯导航入口已移除（内容行里的「现在这条」仍可点）。
    // ⛔ 任何行都不隐藏「回档」；缺文件快照只让弹窗里的
    // 「仅产物/两者」置灰并说明，入口始终存在。
    createElement('span', { key: 'actions', className: 'dsh-rt-version-actions' }, [
      selectable ? createElement('input', {
        key: 'select',
        type: 'checkbox',
        className: 'dsh-rt-select-box',
        title: t('restore.export'),
        'aria-label': t('restore.export'),
        checked: selected === true,
        onChange: () => onSelect(record.versionId),
      }) : null,
      (record.kind === 'delete' || record.kind === 'recall')
        ? createElement('button', { key: 'revert', type: 'button', className: 'dsh-rt-chip', title: t('revert.chipHint'), onClick: onRevertDelete }, t('revert.chip'))
        : null,
      createElement('button', { key: 'restore', type: 'button', className: 'dsh-rt-chip dsh-rt-chip-danger', onClick: onPreview }, t('restore.rollback')),
      createElement('button', { key: 'export', type: 'button', className: 'dsh-rt-chip', onClick: onExport }, t('restore.export')),
    ]),
  ])
}

/**
 * PANEL-LEVEL ERROR BOUNDARY (white-screen regression).
 *
 * The view renders inside the HOST's React tree. A render error with no boundary
 * propagates to the host root, and React unmounts the ENTIRE tree — the user's
 * whole GUI goes blank. This boundary
 * turns any render error of this panel into a small Chinese notice + a Retry
 * button, so the worst case is "this panel is broken", never "the app is gone".
 *
 * It MUST be a class component: React only implements error boundaries through
 * `getDerivedStateFromError` / `componentDidCatch`.
 */
class RetraceErrorBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
  }

  static getDerivedStateFromError(error) {
    return { error: error instanceof Error ? error : new Error(String(error)) }
  }

  componentDidCatch(error) {
    const message = error instanceof Error ? error.message : String(error)
    console.warn(`[dsh-simple-chat-edit] view render failed: ${message}`)
    try {
      const sent = callOp('clientReport', { id: 'view-render-error', source: `view-render-error: ${message}`.slice(0, 200) })
      if (sent && typeof sent.catch === 'function') sent.catch(() => { /* log only */ })
    } catch { /* diagnostics must never break the panel */ }
  }

  render() {
    const error = this.state.error
    if (error === null) return this.props.children
    const t = typeof this.props.t === 'function' ? this.props.t : (key) => key
    const title = typeof this.props.title === 'string' && this.props.title !== '' ? this.props.title : t('view.errorTitle')
    return createElement('div', { className: 'dsh-rt-view dsh-rt-view-error' }, [
      createElement('div', { key: 'title', className: 'dsh-rt-error-title' }, title),
      createElement('div', { key: 'hint', className: 'dsh-rt-view-intro' }, t('view.errorHint')),
      createElement('pre', { key: 'detail', className: 'dsh-rt-error-detail' }, String(error.message ?? error)),
      createElement('button', {
        key: 'retry',
        type: 'button',
        className: 'dsh-rt-chip dsh-rt-error-retry',
        onClick: () => this.setState({ error: null }),
      }, t('view.errorRetry')),
    ])
  }
}

/**
 * Wrap ONE registration surface in the shared `RetraceErrorBoundary`.
 *
 * EVERY React surface this plugin registers goes through here (the chat node rows,
 * the assistant action strip, the settings row, the read-point view), so a render
 * error can only break that one surface — never the host's whole tree. One
 * implementation, no copies.
 *
 * @param {Function} Component - the surface component
 * @param {string} titleKey - i18n key of that surface's failure title
 * @returns {Function} the wrapped slot component
 */
const withPanelBoundary = (Component, titleKey) => (props) => createElement(
  RetraceErrorBoundary,
  {
    t: props?.t,
    title: typeof props?.t === 'function' ? props.t(titleKey) : undefined,
  },
  createElement(Component, props),
)

/**
 * Shared modal frame for the rollback preview and the undo-delete confirm:
 * a fixed scrim over the app plus a CENTERED, SOLID card — never a sheet that
 * stretches across the Edit History panel. Portaled to `document.body` so the
 * panel's overflow/stacking cannot clip or tint it.
 */
function ModalFrame({ children, wide = false }) {
  return createPortal(
    createElement('div', { className: 'dsh-rt-dialog-scrim', role: 'dialog', 'aria-modal': true },
      createElement('div', { className: `dsh-rt-modal-card${wide ? ' dsh-rt-modal-card-wide' : ''}` }, children)),
    document.body)
}

/** Rollback preview + confirm box (scope selector + artifact actions). */
function PreviewBox({ preview, scope, setScope, busy, hasFilePreimage = true, pending = false, stale = false, t, onConfirm, onCancel, onRepreview = () => {} }) {
  const data = preview.data
  const round = roundOf(preview.record?.turn)
  // A quiet change touched no artifacts, so only the CONTEXT rollback is offered
  // (an artifacts-only rollback would be a no-op).
  const contextOnly = preview.contextOnly === true
  const scopes = contextOnly
    ? [['context', 'timeline.contextOnly', 'timeline.contextOnlyDesc']]
    : [
        ['context', 'timeline.contextOnly', 'timeline.contextOnlyDesc'],
        ['artifacts', 'timeline.artifactsOnly', 'timeline.artifactsOnlyDesc'],
        ['both', 'timeline.both', 'timeline.bothDesc'],
      ]
  return createElement(ModalFrame, null, [
    createElement('div', { key: 'title', className: 'dsh-rt-modal-title' }, [
      t('timeline.preview'),
      createElement('span', { key: 'ver', className: 'dsh-rt-modal-sub' }, round === null
        ? t('timeline.previewDesc', { version: preview.versionId, kind: kindLabel(preview.kind, t) })
        : `${t('restore.previewDesc', { round, kind: kindLabel(preview.kind, t) })} · ${preview.versionId}`),
    ]),
    stale && createElement('div', { key: 'stale', className: 'dsh-rt-error' }, t('checkpoint.expired')),
    preview.error && !stale && createElement('div', { key: 'err', className: 'dsh-rt-error' }, preview.error),
    data === null && !preview.error && !stale && createElement('div', { key: 'wait', className: 'dsh-rt-timeline-empty' }, t('timeline.loading')),
    data && createElement('div', { key: 'body', className: 'dsh-rt-modal-body' }, [
      createElement('div', { key: 'ctx', className: 'dsh-rt-modal-line' },
        data.context?.messages > 0
          ? t('timeline.messagesRemoved', { count: data.context.messages })
          : t('timeline.noChanges')),
      // R34: the second confirmation must state WHAT it touches — the message
      // count above, plus the artifact count and the file detail below.
      scope !== 'context' && createElement('div', { key: 'art', className: 'dsh-rt-modal-line' },
        (data.artifacts?.rows?.length ?? 0) > 0
          ? t('timeline.artifactsImpact', { count: data.artifacts.rows.length })
          : t('timeline.filesNone')),
      scope !== 'context' && (data.artifacts?.rows?.length ?? 0) > 0 && createElement('ul', { key: 'files', className: 'dsh-rt-modal-files' }, (data.artifacts?.rows ?? []).slice(0, 12).map((row) =>
        createElement('li', { key: row.path }, [
          createElement('span', { key: 'a', className: `dsh-rt-art-${row.action}` },
            row.action === 'skip' ? `${t('timeline.artifact.skip')} (${row.reason ?? ''})` : (row.action === 'delete' ? t('timeline.artifact.delete') : t('timeline.artifact.restore'))),
          createElement('span', { key: 'p', className: 'dsh-rt-art-path' }, row.path),
        ]))),
      createElement('div', { key: 'scope', className: 'dsh-rt-modal-scope' }, scopes.map(([value, labelKey, descKey]) => {
        // 无文件前像 ⇒ 仅产物/两者不可用（置灰 + 说明「该档无文件快照」）。
        const disabled = !contextOnly && hasFilePreimage === false && value !== 'context'
        return createElement('label', { key: value, className: `dsh-rt-option${disabled ? ' dsh-rt-option-disabled' : ''}` }, [
          createElement('input', { type: 'radio', name: 'rt-scope', checked: scope === value, disabled, onChange: () => setScope(value) }),
          createElement('span', { className: 'dsh-rt-option-text' }, [
            createElement('span', { className: 'dsh-rt-option-label' }, t(labelKey)),
            createElement('span', { className: 'dsh-rt-option-desc' }, disabled ? t('restore.noFileSnapshot') : t(descKey)),
          ]),
        ])
      })),
      hasFilePreimage === false && createElement('div', { key: 'no-files', className: 'dsh-rt-modal-line dsh-rt-modal-risk' }, t('restore.noFileSnapshot')),
      pending && createElement('div', { key: 'pending', className: 'dsh-rt-modal-line dsh-rt-modal-risk' }, t('restore.pendingNotice')),
      createElement('div', { key: 'risk', className: 'dsh-rt-modal-line dsh-rt-modal-risk' }, t('restore.risk')),
    ]),
    createElement('div', { key: 'buttons', className: 'dsh-rt-modal-buttons' }, [
      createElement('button', { key: 'cancel', type: 'button', className: 'dsh-rt-editor-cancel', disabled: busy, onClick: onCancel }, t('timeline.cancel')),
      stale && createElement('button', { key: 'again', type: 'button', className: 'dsh-rt-chip', onClick: onRepreview }, t('checkpoint.repreview')),
      createElement('button', { key: 'confirm', type: 'button', className: 'dsh-rt-editor-send dsh-rt-confirm', disabled: busy || preview.error !== null || stale, onClick: onConfirm },
        busy ? t('timeline.busy') : t('timeline.confirm')),
    ]),
  ])
}

/** 展开态全文滚动框：高度就是 detailSplitOf 预留的那份（px）；超出在框内滚动，行与列表都不被撑开。 */
function fullTextBoxElement(full, boxH, t) {
  if (!useFullText(full) || !Number.isFinite(boxH)) return null
  return createElement('div', { key: 'full-box', className: 'dsh-rt-full-box', style: { height: `${boxH}px` } }, [
    createElement('div', { key: 'label', className: 'dsh-rt-full-label' }, t('what.oldLabel')),
    ...full.replaced.map((entry) => createElement('div', { key: `fe-${entry.seq}`, className: 'dsh-rt-full-entry' }, [
      createElement('span', { key: 'role', className: 'dsh-rt-full-role' }, roleLabel2(entry.role, t)),
      createElement('span', { key: 'text', className: 'dsh-rt-full-text' }, entry.text),
    ])),
    full.truncated === true
      ? createElement('div', { key: 'note', className: 'dsh-rt-full-note' }, t('what.fullTruncated'))
      : null,
  ])
}

/** 撤销删除确认框（unshadow）：确认 → 执行 → 完成；错误原文展示（“请先停止当前生成”这类提示是直接可行动的）。 */
function RevertDeleteBox({ state, t, onConfirm, onCancel }) {
  const { record, phase, error, result } = state
  const count = Number.isSafeInteger(record?.messageCount) && record.messageCount > 0 ? record.messageCount : null
  const doneCount = Number.isSafeInteger(result?.restored) ? result.restored : (count ?? 0)
  const kindText = typeof record?.kind === 'string' ? t('timeline.kind.' + record.kind) || record.kind : ''
  return createElement(ModalFrame, null, [
    createElement('div', { key: 'title', className: 'dsh-rt-modal-title' }, [
      t('revert.title'),
      createElement('span', { key: 'sub', className: 'dsh-rt-modal-sub' }, count === null ? kindText : t('revert.desc', { count })),
    ]),
    phase === 'done'
      ? [
          createElement('div', { key: 'done', className: 'dsh-rt-modal-line' }, result?.alreadyRestored === true ? t('revert.already') : t('revert.done', { count: doneCount })),
          createElement('div', { key: 'reload', className: 'dsh-rt-modal-line dsh-rt-modal-risk' }, t('revert.reloadNotice')),
        ]
      : [
          error !== null && error !== undefined
            ? createElement('div', { key: 'err', className: 'dsh-rt-error' }, error)
            : null,
          createElement('div', { key: 'idle', className: 'dsh-rt-modal-line' }, t('revert.idleNote')),
          createElement('div', { key: 'reload', className: 'dsh-rt-modal-line dsh-rt-modal-risk' }, t('revert.reloadNotice')),
        ],
    createElement('div', { key: 'buttons', className: 'dsh-rt-modal-buttons' }, [
      createElement('button', {
        key: 'close',
        type: 'button',
        className: 'dsh-rt-editor-cancel',
        disabled: phase === 'busy',
        onClick: onCancel,
      }, phase === 'done' ? t('revert.doneClose') : t('timeline.cancel')),
      phase !== 'done' && createElement('button', {
        key: 'confirm',
        type: 'button',
        className: 'dsh-rt-editor-send dsh-rt-confirm',
        disabled: phase === 'busy',
        onClick: onConfirm,
      }, phase === 'busy' ? t('timeline.busy') : t('revert.confirm')),
    ]),
  ])
}

/**
 * Checkpoint restore panel (Batch3): list → preview → confirm → per-file result.
 *
 * Rendered inside the Checkpoints page. Restores land through the Batch2 ops:
 *   checkpointList → checkpointPreview (ticket pinned to the log + per-file
 *   {key,version,action}) → checkpointExecute (CAS write-back + append-only
 *   replay). A stale preview or a drifted file is ALWAYS visible as
 *   "快照已过期，请重新预览" plus a re-preview button — never a silent no-op.
 */
/**
 * The content of one checkpoint row as an ORDERED LINE LIST.
 *
 * Single source of truth: the compact row (line 1 = 动作·时间·计数, line 2 = ONE
 * content line), the expandable detail block, and the row-height math all read
 * this list, so the reserved height can never disagree with what is rendered
 * (the "60px 裁掉内容" regression was exactly such a desync).
 *
 * Line kinds: `now` (现在这条 = the message the action left behind) · `now-same`
 * (its excerpt and the original are the same text ⇒ ONE merged sentence) ·
 * `now-none` (honest notice: recall, or the counterpart is gone) · `old` (verbatim
 * discarded quote) · `compacted` (originals are gone) · `more` ("另有 M 条") ·
 * `summary` (optional AI summary) · `new` (continuation) · `files` (artifact
 * churn, only when the field exists).
 *
 * READ ORDER (user-specified): ② 现在这条 → ③ 原来的内容. ② is never
 * invented: no counterpart ⇒ a notice, never a guess at the round's input (that
 * text is still in the conversation and readable on its own).
 *
 * @param {object} what - lib/boundary-what.js payload
 * @param {string|null} summaryText - usable summary (called + non-empty)
 * @param {{suppressContinue?: boolean, artifacts?: string|null, compaction?: boolean,
 *   now?: {seq:number, role:string, excerpt:string}|null, kind?: string|null}} [options]
 * @returns {{lines: object[], replacedTotal: number}}
 */
function whatLineList(what, summaryText, { suppressContinue = false, artifacts = null, compaction = false, now = null, kind = null } = {}) {
  const rawReplaced = Array.isArray(what?.replaced) ? what.replaced : []
  const replaced = rawReplaced.filter((entry) => typeof entry?.excerpt === 'string' && entry.excerpt !== '')
  const newExcerpt = typeof what?.new?.excerpt === 'string' ? what.new.excerpt : ''
  const replacedTotal = rawReplaced.length + (Number.isInteger(what?.replacedMore) ? what.replacedMore : 0)
  const lines = []
  if (compaction === true) {
    // 宿主压缩：被压缩掉的内容**不在日志里**，而 what.replaced 里那段文本其实是
    // 压缩摘要本身 —— 把它标成"原来的内容"是错的。压缩行固定只给归属说明，
    // **不给任何摘录**。
    lines.push({ kind: 'compacted', key: 'old-compacted', count: replacedTotal })
  } else {
    // ② 现在这条（读者先看到"现在是什么"，再看到被换掉的那一份）
    const nowExcerpt = typeof now?.excerpt === 'string' ? now.excerpt : ''
    const firstOld = replaced.length > 0 ? replaced[0].excerpt : ''
    // ② 与 ③ 的可见文本相同 ⇒ 合并成一句。显示两段一样的引文会让人以为我们
    // 显示错了。
    const mergedSame = kind !== 'recall' && kind !== 'delete' && nowExcerpt !== '' && nowExcerpt === firstOld
    if (kind === 'recall' || kind === 'delete') {
      // 删除**有**内容(被删除的原文),只是没有"新内容"(后续输入是另一件事)。
      // 旧实现无条件写「这条没有新的对应内容」当**首行** ⇒ 真机上 47/64 行都顶着
      // 这句话(读起来像数据缺失/误判)。有原文时改成如实说"删除了 N 条(原文见下)";
      // 连原文都拿不到时,才保留那句诚实的「没有对应内容」。
      if (replacedTotal > 0) lines.push({ kind: 'recall-removed', key: 'recall-removed', count: replacedTotal })
      else lines.push({ kind: 'now-none', key: 'now-none', reason: 'recall' })
    } else if (mergedSame) {
      lines.push({ kind: 'now-same', key: 'now-same', text: nowExcerpt })
    } else if (nowExcerpt !== '') {
      lines.push({ kind: 'now', key: 'now', text: nowExcerpt })
    } else if (kind === 'edit' || kind === 'regenerate') {
      lines.push({ kind: 'now-none', key: 'now-none', reason: 'missing' })
    }
    // ③ 原来的内容（合并句已经说过第一段文本 ⇒ 不再重复它）
    const oldShown = mergedSame ? replaced.slice(1) : replaced
    for (const entry of oldShown) lines.push({ kind: 'old', key: `old-${entry.seq}`, entry })
    const listedCount = mergedSame ? 1 + oldShown.length : replaced.length
    if (replacedTotal > 0 && replaced.length === 0) {
      // Every original was already compacted away ⇒ do NOT print a bare count:
      // say WHY there is no content (host finding).
      lines.push({ kind: 'compacted', key: 'old-compacted', count: replacedTotal })
    } else if (replacedTotal > listedCount) {
      lines.push({ kind: 'more', key: 'old-more', count: replacedTotal - listedCount })
    }
  }
  if (summaryText !== null && summaryText !== undefined) lines.push({ kind: 'summary', key: 'summary', text: summaryText })
  if (!suppressContinue && newExcerpt !== '') lines.push({ kind: 'new', key: 'new', text: newExcerpt })
  if (typeof artifacts === 'string' && artifacts !== '') lines.push({ kind: 'files', key: 'files', text: artifacts })
  return { lines, replacedTotal }
}

/** 行首各段之间的可见分隔符（复制成纯文本也要读得通）。 */
function line1Separator(key) {
  return createElement('span', { key, className: 'dsh-rt-line-sep' }, '\u00b7')
}

/** The usable summary of one digest (`called` + non-empty), else null. */
function summaryTextOf(digest) {
  return digest?.called === true && typeof digest.summary === 'string' && digest.summary.trim() !== '' ? digest.summary : null
}

/**
 * Render ONE line of `whatLineList`.
 *
 * `onJump` (optional) makes the ② line itself the jump target — the SAME action
 * as the row-end 「跳转」 chip, not a second entry: clicking "现在这条" takes you
 * to that message.
 */
function whatLineElement(line, t, { onJump = null } = {}) {
  if (line === null || line === undefined) return null
  if (line.kind === 'now') {
    return createElement('div', { key: line.key, className: 'dsh-rt-what-quote dsh-rt-what-now' }, [
      createElement('span', { key: 'label', className: 'dsh-rt-what-label' }, t('what.nowLabel')),
      typeof onJump === 'function'
        ? createElement('button', {
            key: 'jump',
            type: 'button',
            className: 'dsh-rt-what-text dsh-rt-what-jump',
            title: t('timeline.jump'),
            'aria-label': t('timeline.jump'),
            onClick: onJump,
          }, `「${line.text}」`)
        : createElement('span', { key: 'text', className: 'dsh-rt-what-text' }, `「${line.text}」`),
    ])
  }
  if (line.kind === 'now-same') {
    // 合并句：只说一次文本，仍然可跳转（② 的动作没有因为合并而消失）。
    return createElement('div', { key: line.key, className: 'dsh-rt-what-quote dsh-rt-what-now dsh-rt-what-same' }, [
      createElement('span', { key: 'label', className: 'dsh-rt-what-label' }, t('what.resentSame')),
      typeof onJump === 'function'
        ? createElement('button', {
            key: 'jump',
            type: 'button',
            className: 'dsh-rt-what-text dsh-rt-what-jump',
            title: t('timeline.jump'),
            'aria-label': t('timeline.jump'),
            onClick: onJump,
          }, `「${line.text}」`)
        : createElement('span', { key: 'text', className: 'dsh-rt-what-text' }, `「${line.text}」`),
    ])
  }
  if (line.kind === 'now-none') {
    // 取不到就如实说（区分"本来就没有"与"已经不在日志里"），不编造。
    return createElement('div', { key: line.key, className: 'dsh-rt-what-more dsh-rt-what-none' },
      line.reason === 'recall' ? t('what.noNewRecall') : t('what.noNewMissing'))
  }
  if (line.kind === 'old') {
    // 第二行：「原来的内容：{角色}「原文」」——不露原始 seq，也不说"丢弃"。
    return createElement('div', { key: line.key, className: 'dsh-rt-what-quote dsh-rt-what-old' }, [
      createElement('span', { key: 'label', className: 'dsh-rt-what-label' }, t('what.oldLabel')),
      createElement('span', { key: 'role', className: 'dsh-rt-what-role' }, roleLabel2(line.entry.role, t)),
      createElement('span', { key: 'text', className: 'dsh-rt-what-text' }, `「${line.entry.excerpt}」`),
    ])
  }
  if (line.kind === 'recall-removed') {
    // 删除行:先说清"删除了多少条",原文紧跟在下面(不再用"没有新内容"当标题)
    return createElement('div', { key: line.key, className: 'dsh-rt-what-more dsh-rt-what-recall' }, t('what.recallRemoved', { count: line.count }))
  }
  if (line.kind === 'compacted') {
    return createElement('div', { key: line.key, className: 'dsh-rt-what-more' }, t('what.compacted', { count: line.count }))
  }
  if (line.kind === 'more') {
    return createElement('div', { key: line.key, className: 'dsh-rt-what-more' }, t('what.more', { count: line.count }))
  }
  if (line.kind === 'summary') {
    return createElement('div', { key: line.key, className: 'dsh-rt-what-summary' }, [
      createElement('span', { key: 'tag', className: 'dsh-rt-what-summary-tag' }, t('what.summaryTag')),
      createElement('span', { key: 'text', className: 'dsh-rt-what-summary-text' }, line.text),
    ])
  }
  if (line.kind === 'new') {
    return createElement('div', { key: line.key, className: 'dsh-rt-what-quote dsh-rt-what-new' }, [
      createElement('span', { key: 'tag', className: 'dsh-rt-what-new-tag' }, t('what.currentLabel')),
      createElement('span', { key: 'text', className: 'dsh-rt-what-text' }, `「${line.text}」`),
    ])
  }
  if (line.kind === 'files') {
    return createElement('div', { key: line.key, className: 'dsh-rt-version-files' }, line.text)
  }
  if (line.kind === 'text') {
    return createElement('div', { key: line.key, className: 'dsh-rt-version-text' }, line.text)
  }
  return null
}


// ---------------------------------------------------------------------------
// Conversation Definition registration (new host / old host)
// ---------------------------------------------------------------------------
/**
 * Resolve the registration entry point of a conversation service.
 *
 * 当前基座把注册表挂在服务**内部**:`uiConversation`(UiConversation 类,公开方法只有
 * binding/imageUrl/peekImageUrl/seedImageUrl/inspectSystemPrompt/inspectRequestPrompt/drop
 * —— **没有 register**;类体里连 "register" 这个词都不出现),官方入口是
 * `ctx.uiConversation.events.register(definition)`(asar 内 29 处官方调用点全是这一形态,
 * 类型侧 `ConversationEventRegistry.register` 还会用 `assertDefinitionTarget` 校验
 * target/buildViewNode 成对)。旧基座的 `conversationEvents` 则把 `register` 直接放在服务上。
 *
 * 两个形状都支持。返回 `null` = 服务实例上没有可用入口 —— 调用方要留一行日志,
 * 不能像 0.4.26 那样静默跳过(那正是 「装上插件后没有编辑和删除」的直接成因)。
 *
 * @param {unknown} service - `ctx.get('uiConversation')` / `ctx.get('conversationEvents')`
 * @returns {{ register: (definition: object) => () => void, via: 'events'|'self' }|null}
 */
function conversationRegistrar(service) {
  if (service === null || typeof service !== 'object') return null
  const events = service.events
  if (events !== null && typeof events === 'object' && typeof events.register === 'function') {
    return { register: (definition) => events.register(definition), via: 'events' }
  }
  if (typeof service.register === 'function') {
    return { register: (definition) => service.register(definition), via: 'self' }
  }
  return null
}

// ---------------------------------------------------------------------------
// Plugin
// ---------------------------------------------------------------------------
export function apply(ctx) {
  const disposeStyle = ensureStyle()
  ctx.effect(() => () => disposeStyle(), 'dsh-simple-chat-edit: styles')
  // Settings changed in ANOTHER tab must land here too (the storage event is the
  // only signal a same-origin page gets); without this, two settings tabs drift.
  ctx.effect(() => configStore.sync(), 'dsh-simple-chat-edit: cross-tab config sync')
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-simple-chat-edit: dictionaries')
  // 删除前暂停：接线**官方停止入口**——客户端会话面 `session.cancel()`（与官方停止
  // 按钮同源，勘察见文件上半段 pauseRunningTurn 的注释）。服务**惰性**现取：本 apply
  // 可能早于 'sessions' 的 provide（rootCtx.reflect.provide("sessions", …)，
  // dsh-api-session-controller/lib/client.js）⇒ 每次点击时再取；取不到就返回
  // {ok:false}（= 不可用，客户端留痕后照常删除，绝不阻塞）。
  ctx.effect(() => {
    __setRecallPauseDeps({
      interrupt: (sessionId) => {
        try {
          const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : undefined
          const session = typeof sessions?.binding === 'function' ? sessions.binding(sessionId)?.session : undefined
          if (session && typeof session.cancel === 'function') return session.cancel()
          const remote = typeof ctx.get === 'function' ? ctx.get('remote') : undefined
          const cancel = remote?.session?.cancel
          if (typeof cancel === 'function') return cancel.call(remote.session, { sessionId })
        } catch (error) {
          return { ok: false, error: { code: 'interrupt-failed', message: String(error) } }
        }
        return { ok: false, error: { code: 'interrupt-unavailable', message: 'no client session.cancel surface' } }
      },
    })
    return () => __setRecallPauseDeps(null)
  }, 'dsh-simple-chat-edit: recall pause (official session.cancel)')
  // 删除回填（文本 + 图片）的依赖接线：会话读字节（首选）/ 草稿附件注册 / 旧宿主 URL 兜底。
  // 三个面都**惰性现取**且 try/catch 上报（apply 可能早于服务 provide；缺服务 = 降级不崩）。
  ctx.effect(() => {
    __setRecallRefillDeps({
      sessionOf: (sessionId) => {
        try {
          const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : undefined
          return typeof sessions?.binding === 'function' ? (sessions.binding(sessionId)?.session ?? null) : null
        } catch (error) { reportBadgeFailure('recallRefill', `sessions.binding 异常: ${error?.message ?? error}`); return null }
      },
      conversation: () => {
        try { return typeof ctx.get === 'function' ? (ctx.get('conversation') ?? null) : null } catch (error) {
          reportBadgeFailure('recallRefill', `conversation 服务异常: ${error?.message ?? error}`); return null
        }
      },
      imageUrl: (sessionId, attachment) => {
        try {
          const ui = typeof ctx.get === 'function' ? ctx.get('uiConversation') : undefined
          return ui && typeof ui.imageUrl === 'function' ? ui.imageUrl(sessionId, attachment) : null
        } catch (error) { reportBadgeFailure('recallRefill', `imageUrl 异常: ${error?.message ?? error}`); return null }
      },
    })
    return () => __setRecallRefillDeps(null)
  }, 'dsh-simple-chat-edit: recall attachment refill')
  // 不再自动批量重命名会话标题（issue #7）：客户端启动路径零标题写入。
  // （`bootstrapBadgeTitles` 仅保留为显式内部工具；不再有启动触发点。）
  // 侧栏会话标识注入层：**增强不替换** + MutationObserver 保活。
  // 数据源 = **既有客户端会话标识缓存**（canonicalBadgeOf，由宿主路由 badgeMap 填充）⇒ **表不进发布面**。
  // 缓存为空时**只在本 effect 内**发一次 badgeMap（不碰默认关着的启动路径 __DSH_RETRACE_BADGE_BOOTSTRAP）。
  ctx.effect(() => () => {}, 'dsh-simple-chat-edit: sidebar badge')
  const t = ctx.locale.bind(NS)


  // ★ 故障 2：用户报「插件装好后客户端没有编辑和删除了」。第一手定因：
  //   宿主侧一切正常（route + watchdog 心跳都在），boot manifest 里本插件行也在
  //   （application 批，inject=[slots,locale]）⇒ 客户端半**装载了**；缺的是会话
  //   Definition 的注册。旧代码 `ctx.get('uiConversation').register(...)` 把注册入口
  //   当在**服务自身**上，而 2.0.9 的 uiConversation 把注册表放在 `.events` 上
  //   （见 conversationRegistrar 的注释）⇒ 守卫
  //   `typeof conversationEvents.register === 'function'` **恒 false** ⇒ 四个
  //   Definition 静默不注册 ⇒ user-actions 行 / marker 节点 / 编辑参考行全都不出现
  //   （用户看到的就是"没有编辑和删除了"），而 boot 全绿、无任何报错。
  //   修法三条：
  //   1) 取值分两层：新形态 `.events.register`，旧宿主保留服务自身的 `register`；
  //   2) 等待用 `ctx.inject([...])` 子 fiber —— **静态 `export const inject` 里不加
  //      服务名**：旧宿主没有该服务时本插件行会永久 pending ⇒ `assertEntriesActive()`
  //      抛 `web boot: … did not activate` ⇒ **整个 renderer 起不来**；
  //      子 fiber 不是 loader entry（`assertEntriesActive` 只遍历 `ctx.loader.entries()`），
  //      等不到也不影响 boot；
  //   3) 结果一律留一行宿主日志（见 sendClientReport）——"静默降级"本身就是第二层原因。
  //
  //   槽位计数口径：`slots` = 真正落进注册表的座位数（0..7）；`seats` = 本半发起的
  //   挂载点数（恒 7）。分开报是因为那些座位由**同批**其它插件行声明，并发 boot 下
  //   apply 时刻可能还没声明（`slots.inject` 会延后到声明时再回调）。
  let slotMounted = 0
  let slotSeats = 0
  let definitionsCount = 0
  let definitionsSource = 'none'
  let reportLines = 0
  let lastReportKey = ''
  const sendClientReport = () => {
    // 只打日志（宿主 handler 只走 logger.info），不落盘、不写会话。
    // 每次 apply 最多两行：一行现状 + 一行"状态真的变了"的更正（例如兜底先报了
    // definitions=0，随后服务就绪注册成功）。同一状态重复上报被抑制。
    const key = `${definitionsCount}|${definitionsSource}`
    if (reportLines > 0 && (key === lastReportKey || reportLines >= 2)) return
    reportLines += 1
    lastReportKey = key
    try {
      const sent = callOp('clientReport', {
        id: name,
        inject: [...inject],
        definitions: definitionsCount,
        slots: slotMounted,
        seats: slotSeats,
        source: definitionsSource,
      })
      if (sent && typeof sent.catch === 'function') sent.catch(() => { /* 上报失败不影响业务路径 */ })
    } catch {
      /* 上报失败不影响业务路径 */
    }
  }
  const scheduleClientReport = (delayMs) => {
    // 动态客户端 realm 把裸 setTimeout/setInterval 换成了会抛错的"教学陷阱"
    // （dsh-cordis-client-runner 的 closureTraps），所以定时器只走 window.*；
    // 没有 window（单测/无 DOM 环境）时退到微任务——语义一样：等本次 apply 的同步段
    // 跑完再报，这样槽位计数才是终值。
    const schedule = typeof window === 'undefined' ? undefined : window.setTimeout
    if (typeof schedule === 'function') {
      schedule(sendClientReport, delayMs)
      return
    }
    if (typeof queueMicrotask === 'function') {
      queueMicrotask(sendClientReport)
      return
    }
    sendClientReport()
  }
  // 兜底：两边服务都没等到时也要留下一行 definitions=0 的痕迹（窗口取 3s：同批服务
  // 就绪通常在毫秒级，正常路径在注册成功时就已报过，这里只是失败可见性）。
  scheduleClientReport(3000)
  const registerConversationDefinitions = (serviceName, service) => {
    if (definitionsCount > 0) return true
    const registrar = conversationRegistrar(service)
    if (registrar === null) {
      if (service !== undefined && service !== null) definitionsSource = `${serviceName}.no-register-entry`
      return false
    }
    // register() 返回的 disposer 要挂 ctx.effect：否则 Definition 会活过插件卸载/
    // 热重载，下一次 apply 直接 "already registered"（0.4.x review：设置里切一次就崩）。
    const disposeDefinitions = [
      registrar.register(userActionsDefinition),
      registrar.register(assistantEditDefinition),
      registrar.register(recallMarkerDefinition),
      // 第 1 段审计 `compaction/prune` 的读端上下文：不建视图（无 target），只为
      // 「顶层 provenance 被剥掉时取出被遮蔽集合」提供一个可按 kind 取到的相邻上下文
      // （0.4.12 的 data.shadowedSeqs 冗余已随官方词表收紧取消）。
      registrar.register(auditContextDefinition()),
    ]
    definitionsCount = disposeDefinitions.length
    definitionsSource = `${serviceName}.${registrar.via}`
    ctx.effect(
      () => () => disposeDefinitions.forEach((dispose) => { try { dispose() } catch { /* 幂等 disposer */ } }),
      `dsh-simple-chat-edit: conversation definitions (${definitionsSource})`,
    )
    scheduleClientReport(0)
    return true
  }
  if (!registerConversationDefinitions('uiConversation', ctx.get('uiConversation'))) {
    // 客户端 shell 的 plugin boot 是 Promise.all（同批并发、无先后次序）⇒ 同批的
    // ui-conversation 行可能还没 apply。子 fiber 等它就绪（不阻塞、不影响 boot）。
    ctx.inject(['uiConversation'], (child) => {
      if (!registerConversationDefinitions('uiConversation', child.get('uiConversation'))) scheduleClientReport(0)
    })
  }
  if (definitionsCount === 0 && !registerConversationDefinitions('conversationEvents', ctx.get('conversationEvents'))) {
    // 旧宿主回退（2.0.9 上这个服务已不存在 ⇒ 子 fiber 永久等待，无害）。
    ctx.inject(['conversationEvents'], (child) => {
      if (!registerConversationDefinitions('conversationEvents', child.get('conversationEvents'))) scheduleClientReport(0)
    })
  }

  // 槽位挂载：计数只用于自报（slots/seats），不改原有 slot.inject 语义。
  const mountSlot = (seat, mount) => {
    slotSeats += 1
    return ctx.slots.inject(seat, () => {
      const dispose = mount()
      slotMounted += 1
      return dispose
    })
  }

  mountSlot('conversation.chat.assistant-actions', () => ctx.slots.register({
    name: 'conversation.chat.assistant-actions',
    id: 'retrace',
    order: 20,
    locale: NS,
  }, withPanelBoundary(AssistantActions, 'panel.error.actions')))

  // Edit / version ring / delete for a durable user message. Registered in the
  // NATIVE action row (between the copy button and the branch control) so the
  // buttons inherit the core hover cadence and glyph styling.
  mountSlot('conversation.chat.user-actions', () => ctx.slots.register({
    name: 'conversation.chat.user-actions',
    id: 'retrace',
    order: 20,
    locale: NS,
  }, withPanelBoundary(UserMessageActions, 'panel.error.actions')))

  // Frame-wide dialog host: the action row fades its subtree with `opacity`,
  // so a confirmation rendered there would be invisible.
  mountSlot('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'retrace-dialog',
    order: 100,
    locale: NS,
  }, withPanelBoundary(MessageDialogOverlay, 'panel.error.actions')))

  mountSlot('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node',
    key: 'assistant-edit',
    locale: NS,
  }, withPanelBoundary(AssistantEditNode, 'panel.error.assistantEdit')))

  mountSlot('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node',
    key: 'user-actions',
    locale: NS,
  }, withPanelBoundary(UserActionsRow, 'panel.error.userActions')))

  mountSlot('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node',
    key: 'recall-marker',
    locale: NS,
  }, withPanelBoundary(RecallMarkerRow, 'panel.error.marker')))

  // P0 (0.4.2, trajectory-leverage) — the version timeline as an official
  // conversation view tab (next to 对话/轨迹). The view shell + switching are
  // the official mechanisms; the versions data channel stays plugin-owned
  // (projection push frames → HTTP /versions fallback).
  mountSlot('conversation.view', () => ctx.slots.register({
    name: 'conversation.view',
    id: 'retrace',
    order: 20,
    locale: NS,
    label: () => t('view.retrace'),
    inject: (sessionId, actions) => ({
      actions,
      store: ctx.get?.('sessions')?.binding?.(sessionId)?.session,
    }),
    // The boundary wraps the view INSIDE the host's React tree, so a render error
    // can only break this panel (never the whole GUI).
  }, withPanelBoundary(RetraceView, 'view.errorTitle')))

  // Settings live on the plugin's own page (Plugins → dsh-simple-chat-edit),
  // keyed by the npm package name: `plugins.bundle.config` is rendered by the
  // Plugins page between the bundle's description and its rows. Nothing is
  // registered in Settings → General any more.
  mountSlot('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config',
    key: name,
    locale: NS,
  }, withPanelBoundary(OptionsRow, 'panel.error.options')))
}
