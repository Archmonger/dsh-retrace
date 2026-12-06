/**
 * kernel-fold · 面折叠入口的跨宿主代际解析
 *
 * 宿主把 foldSurface 从 @deepseek-ai/dsh-session 挪到了 @deepseek-ai/dsh-session-store：
 *   - @deepseek-ai/dsh-session ≤0.2.2（含 0.2.2-rc.5）   导出 foldSurface(events, projections = [])
 *   - @deepseek-ai/dsh-session 0.2.3-alpha.4+            不再导出 foldSurface
 *   - @deepseek-ai/dsh-session-store 0.2.3-alpha.4       导出 foldSurface(events, projections = [])
 * session-store 只存在于 0.2.3-alpha.4 这一代（更早的宿主没有这个包）。
 *
 * 两侧都不能静态具名 import：
 *   - 旧宿主没有 session-store ⇒ 具名 import 在链接期 ERR_MODULE_NOT_FOUND；
 *   - 新宿主没有 dsh-session 的 foldSurface ⇒ 具名 import 在链接期 SyntaxError
 *     （"does not provide an export named 'foldSurface'"）。
 * 故这里只静态 import 命名空间（不校验具名导出），缺符号时再按需动态 import 新包。
 * 顶层 await 由 ESM 加载器（含宿主 cordis loader 的 internal.import）正常等待。
 */
import * as sessionKernel from '@deepseek-ai/dsh-session'

let fold = sessionKernel.foldSurface

if (typeof fold !== 'function') {
  try {
    const store = await import('@deepseek-ai/dsh-session-store')
    fold = store.foldSurface
  } catch {
    // 旧宿主没有这个包：保持未解析，下面的兜底给出指名道姓的错误。
  }
}

/**
 * 解析不到时**不在模块加载期抛**（那会让整个插件 boot 失败，违背"降级不阻塞"），
 * 而是返回一个只在真正调用折叠时才报错的实现 —— 调用点保持同步签名不变。
 */
function unavailable() {
  throw new Error(
    'retrace: kernel foldSurface unavailable — the host exports it from neither '
    + '@deepseek-ai/dsh-session (<=0.2.2) nor @deepseek-ai/dsh-session-store (>=0.2.3-alpha.4)',
  )
}

/** 宿主内核的面折叠入口（与写入端同口径：replace 插 marker、遮蔽移除节点）。 */
export const foldSurface = typeof fold === 'function' ? fold : unavailable
