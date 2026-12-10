/**
 * dsh-simple-chat-edit — client stylesheet (injected <style>).
 *
 * Split out of lib/client.js (published per-file byte limit). STYLE_ID/CSS were
 * module-private in lib/client.js and stay private there (imported, not
 * re-exported); only the file they live in changed.
 */
// ---------------------------------------------------------------------------
// Styles (plain injected <style>; removed with the plugin)
// ---------------------------------------------------------------------------
export const STYLE_ID = 'dsh-simple-chat-edit-css'
export const CSS = `
.dsh-rt-strip{display:inline-flex;align-items:center;gap:2px}
.dsh-rt-icon{width:28px;height:28px;color:var(--dsw-alias-label-tertiary);cursor:pointer;background:transparent;border:none;border-radius:28px;display:inline-flex;justify-content:center;align-items:center;padding:0;font-size:14px;line-height:1}
.dsh-rt-icon:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
.dsh-rt-icon:disabled{opacity:.4;cursor:default}
.dsh-rt-icon:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.dsh-rt-user-row{display:flex;flex-direction:column;align-items:flex-end;gap:4px;margin-top:2px}
/* 用户消息操作行 —— 与官方操作行**视觉合并**（临时对齐方案：上游未提供用户消息侧
   actions 插槽）。本节点是紧邻用户消息节点的下一个 flow 节点，官方操作行在**上一个**
   flow 节点内部（消息节点最后一个子元素，行高 28px、右对齐）⇒ 这里只动本节点：
   · 纵向对齐 = 运行时把本行占位归零（margin-top:-28px，自己的高度）后只读量官方行与本行的
     top 差，写成根节点的 translateY（不猜官方行高/间距）；
   · 水平顺序 = 运行时把官方行右移让位（client.js 写 [data-clock] 行的 margin-right =
     本行宽度 + 8px）⇒ 视觉 [时间戳][复制][重发][删除]，本行贴容器右边；
   · 量不到官方行 ⇒ 降级为自然文档流（紧贴官方行下方一行、右对齐），不加 transform、
     不改官方样式；
   · 根盒子 pointer-events:none（本行上移后覆盖消息底边区域，不挡官方按钮的 hover/click），
     操作区自身恢复 pointer-events:auto。
   上游若提供用户消息侧 actions 插槽，应改用官方插槽并删除本块。 */
.dsh-rt-user-row-inline{position:relative;z-index:1;display:flex;width:max-content;margin-left:auto;height:28px;align-items:center;gap:8px;padding:0;pointer-events:none}
.dsh-rt-user-row-inline .dsh-rt-user-actions{display:inline-flex;align-items:center;gap:8px;pointer-events:auto}
.dsh-rt-user-actions{display:inline-flex;gap:6px}
.dsh-rt-chip{color:var(--dsw-alias-label-tertiary);cursor:pointer;background:var(--dsw-alias-interactive-bg-hover);border:none;border-radius:12px;padding:2px 10px;font-size:12px;line-height:20px}
.dsh-rt-chip:hover:not(:disabled){color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-interactive-bg-hover-solid)}
.dsh-rt-chip:disabled{opacity:.5;cursor:default}
.dsh-rt-chip:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
/* 用户消息操作行按钮：对齐官方原生操作按钮 —— 继承字体/字号，高度/圆角/hover 用官方
   token；默认透明简洁，hover 才出现背景。仅覆盖本行按钮（不影响其它 chip 用途）。 */
/* ---- dsh-simple-chat-edit: pencil + version ring (message-edit-plugin style) ---- */
/* 铅笔图标按钮：复用官方图标按钮观感（.dsh-rt-icon），单独类便于定位。 */
.dsh-rt-pencil{flex:none}
/* 版本环：‹ i/m › —— 与参考插件 .mtx-ring 同构（tabular-nums、22px 箭头按钮）。 */
.dsh-rt-ring{flex:none;display:inline-flex;align-items:center;gap:2px}
.dsh-rt-ring-btn{width:22px;height:22px;color:var(--dsw-alias-label-tertiary);cursor:pointer;background:transparent;border:none;border-radius:22px;display:inline-flex;justify-content:center;align-items:center;padding:0;font-size:13px;line-height:1}
.dsh-rt-ring-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
.dsh-rt-ring-btn:disabled{opacity:.35;cursor:default}
.dsh-rt-ring-btn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.dsh-rt-ring-count{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:20px;font-variant-numeric:tabular-nums;min-width:34px;text-align:center;user-select:none}
/* 历史版本只读预览：环上切到旧版本时，在本行下方展示该版本文本。 */
.dsh-rt-version-preview{width:min(640px,88%);box-sizing:border-box;border:1px dashed var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-elevated);border-radius:12px;padding:8px 14px;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px;white-space:pre-wrap;overflow-wrap:anywhere;max-height:160px;overflow-y:auto}
/* 编辑框：视觉匹配原始气泡（data-message-bubble）—— 几何由 measureBubbleSurface()
   在点击铅笔时量一次真实气泡的渲染结果（宽度/内边距/边框/圆角/字体/背景），内联到编辑面。
   唯一差异：背景色区分"正在编辑"状态 + 右下角 Cancel/Send 按钮。
   下面是量不到气泡时的静态近似（宽度轴与 .userStack 同公式；背景在气泡色上
   掺 12% 正文字色 ⇒ 编辑态可见地区分于普通气泡）。 */
.dsh-rt-editor{display:flex;flex-direction:column;gap:10px;width:100%;box-sizing:border-box;max-width:min(calc(var(--dsh-chat-content-width,748px)*.702),82%);border:none;border-radius:var(--dsw-radius-xl);background:color-mix(in srgb, var(--dsw-specific-bubble,#303034) 88%, var(--dsw-alias-label-primary,#e6e6e6));padding:10px 16px;font-size:var(--dsh-content-font-size,14px);line-height:calc(22px + var(--dsh-content-font-delta,0px))}
.dsh-rt-textarea{resize:none;width:100%;box-sizing:border-box;color:var(--dsw-alias-label-primary);background:transparent;border:none;border-radius:0;outline:none;padding:0;font:inherit;overflow:hidden}
.dsh-rt-textarea:focus{box-shadow:none}
.dsh-rt-editor-buttons{display:flex;justify-content:flex-end;align-items:center;gap:8px}
.dsh-rt-editor-send,.dsh-rt-editor-cancel{height:32px;box-sizing:border-box;cursor:pointer;border-radius:999px;padding:0 18px;font:inherit;font-size:13px;line-height:30px}
.dsh-rt-editor-send{color:#fff;background:var(--dsw-alias-button-info-fill);border:1px solid transparent}
.dsh-rt-editor-send:hover:not(:disabled){background:var(--dsw-alias-button-info-hover)}
.dsh-rt-editor-send:disabled{opacity:.4;cursor:default}
.dsh-rt-editor-cancel{color:var(--dsw-alias-label-secondary);background:transparent;border:1px solid var(--dsw-alias-border-l2)}
.dsh-rt-editor-cancel:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.dsh-rt-editor-cancel:disabled{opacity:.4;cursor:default}
.dsh-rt-editor-send:focus-visible,.dsh-rt-editor-cancel:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.dsh-rt-error{display:flex;flex-direction:column;align-items:flex-end;gap:6px;color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px;max-width:min(525px,82%)}
.dsh-rt-error-text{text-align:right}
/* 兜底动作（仅改文本/保留后续）：只在重开被守卫拒绝时出现，**不与主按钮并列**。 */
.dsh-rt-error-fallback{display:flex;flex-direction:column;align-items:flex-end;gap:4px;padding:6px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-elevated)}
.dsh-rt-error-why{color:var(--dsw-alias-label-tertiary);text-align:right}
.dsh-rt-fallback-send{align-self:flex-end}
.dsh-rt-pause-note{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;max-width:min(525px,82%)}
/* 回填降级提示（图片/文本未能回填）：与暂停提示并列显示、互不覆盖。 */
.dsh-rt-restore-tools{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:2px 0 6px}
.dsh-rt-search{flex:1 1 180px;min-width:140px;box-sizing:border-box;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);font:inherit;padding:2px 8px}
/* 下拉框：--dsw-alias-bg-elevated 在宿主里**没有定义**（背景算出来是透明的），
   原生 option 弹层又不受页面配色控制 —— 深色主题下就是浅字浅底。这里用宿主
   真实存在的 token 显式给出控件与选项的前景/背景。 */
.dsh-rt-filter{color:var(--dsw-alias-label-primary);background-color:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);font:inherit;font-size:12px;padding:2px 4px}
.dsh-rt-filter option{color:var(--dsw-alias-label-primary);background-color:var(--dsw-alias-bg-layer-2)}
/* 行首勾选框：常驻可见（不再 hover 才出现），占据原「宽度手柄」的位置；
   外层容器撑满行高、水平/竖直居中。 */
.dsh-rt-row-select{flex:none;display:flex;align-items:center;justify-content:center;width:18px;align-self:stretch}
.dsh-rt-select-box{width:16px;height:16px;margin:0;cursor:pointer;accent-color:var(--dsw-alias-state-business-primary)}
.dsh-rt-turn-group{position:absolute;left:0;right:0;height:28px;display:flex;align-items:center;gap:8px;padding:0 4px}
.dsh-rt-turn-head{cursor:pointer;color:var(--dsw-alias-label-secondary);background:transparent;border:none;font:inherit;font-size:12px;padding:2px 6px;border-radius:var(--dsw-radius-sm)}
.dsh-rt-turn-head:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dsh-rt-branch-1{box-shadow:inset 2px 0 0 var(--dsw-alias-label-secondary)}
.dsh-rt-branch-2{box-shadow:inset 2px 0 0 var(--dsw-alias-state-warning-primary)}
.dsh-rt-options{display:flex;flex-direction:column;gap:8px;padding:2px 0}
.dsh-rt-options-title{color:var(--dsw-alias-label-secondary);font-size:13px;font-weight:600;line-height:20px}
.dsh-rt-option{display:flex;align-items:center;gap:8px;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px;cursor:pointer}
.dsh-rt-option-text{display:flex;flex-direction:column;gap:1px;min-width:0}
.dsh-rt-option-label{color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px}
.dsh-rt-option-desc{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:17px}
.dsh-rt-option input{accent-color:var(--dsw-alias-state-business-primary)}
/* ---- P1 timeline (conversation view tab) ---- */

.dsh-rt-view{box-sizing:border-box;display:flex;flex-direction:column;gap:6px;flex:1 1 0%;min-height:0;overflow:hidden;padding:12px 16px 0}
.dsh-rt-timeline-head{display:flex;align-items:center;gap:8px;flex:none}
/* 页首工具区的「清理」块：按钮 + 就地结果/失败（长文本截断，悬停看全文）。 */
.dsh-rt-title-clean{display:inline-flex;align-items:center;gap:6px;min-width:0}
.dsh-rt-title-clean-result{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:260px}
.dsh-rt-title-clean-error{display:block;font-size:11px;line-height:16px;max-width:260px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dsh-rt-timeline-title{color:var(--dsw-alias-label-primary);font-size:13px;font-weight:600;line-height:20px;flex:1}
.dsh-rt-view-intro{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;flex:none;padding:2px 0 4px}
/* 页首：这是什么（带次数）+ 顺序提示 */
.dsh-rt-intro-order{color:var(--dsw-alias-label-tertiary);margin-left:6px}
/* 第二行的口径前缀 */
.dsh-rt-what-label{flex:none;color:var(--dsw-alias-label-caption);font-size:11px;line-height:16px}
/* 行尾「›」：这一档可以点开 */
/* 逐级引导线：文本里仍是「│ 」（复制成纯文本也读得出来），画面上是一条该级配色的
   细色条——缩进不靠量像素，色条本身就说清"谁在谁下面"。 */
/* 展开层内悬浮收起条：sticky + 高度 0 ⇒ 视觉上钉在列表视口顶部，但不占内容高度
   （虚拟化的前缀和只由行模型决定；任何进流元素都会让 offsets 与渲染错位）。 */
.dsh-rt-collapse-hint{position:sticky;top:6px;height:0;display:flex;justify-content:center;align-items:flex-start;z-index:3;pointer-events:none}
.dsh-rt-collapse-hint-btn{pointer-events:auto;box-shadow:0 2px 8px var(--dsw-alias-bg-mask,rgba(0,0,0,.18));background:var(--dsw-alias-bg-elevated,var(--dsw-alias-bg-base));border:1px solid var(--dsw-alias-border-l2)}
.dsh-rt-what-none{color:var(--dsw-alias-label-secondary);font-style:normal}
.dsh-rt-what-jump{background:none;border:0;padding:0;margin:0;font:inherit;color:var(--dsw-alias-state-info-primary);cursor:pointer;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
.dsh-rt-what-jump:hover{text-decoration:underline}
.dsh-rt-line-sep{flex:none;color:var(--dsw-alias-label-caption);font-size:11px;line-height:16px}
.dsh-rt-version-round{flex:none;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px}
.dsh-rt-row-open{flex:none;background:transparent;border:none;padding:0 2px;margin-top:1px;cursor:pointer;color:var(--dsw-alias-label-tertiary);font-size:14px;line-height:16px}
.dsh-rt-row-open:hover{color:var(--dsw-alias-label-primary)}
/* 面板级错误边界：坏的是这一块（不是整页） */
.dsh-rt-view-error{gap:6px;padding:12px}
.dsh-rt-error-title{color:var(--dsw-alias-state-error-primary);font-size:13px;font-weight:600;line-height:20px}
.dsh-rt-error-detail{margin:0;color:var(--dsw-alias-label-tertiary);font-family:var(--dsw-font-mono);font-size:11px;line-height:16px;white-space:pre-wrap;word-break:break-all}
.dsh-rt-error-retry{align-self:flex-start}
/* Filtered host-side replacements: one muted line, never a timeline row. */
.dsh-rt-host-note{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;flex:none;padding:2px 0}
.dsh-rt-timeline-git{display:flex;align-items:center;gap:6px;flex:none;border:1px dashed var(--dsw-alias-border-l2);border-radius:8px;padding:4px 8px}
.dsh-rt-doctor{border-color:var(--dsw-alias-state-warning-primary);background:var(--dsw-alias-state-warn-tertiary)}
.dsh-rt-doctor .dsh-rt-timeline-git-text{color:var(--dsw-alias-state-warning-primary)}
.dsh-rt-timeline-git-text{color:var(--dsw-alias-label-caption);font-size:11px;line-height:16px}
.dsh-rt-timeline-list{overflow-y:auto;flex:1;min-height:0;position:relative;--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2)}
.dsh-rt-timeline-empty{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;padding:12px 4px;text-align:center}
.dsh-rt-version{position:absolute;left:0;right:0;height:60px;box-sizing:border-box;display:flex;align-items:flex-start;gap:8px;border:1px solid transparent;border-radius:10px;padding:6px 8px;overflow:hidden}
.dsh-rt-version:hover{background:var(--dsw-alias-interactive-bg-hover);border-color:var(--dsw-alias-border-l2)}
.dsh-rt-version-body{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.dsh-rt-version-line{display:flex;align-items:center;gap:8px;min-width:0;white-space:nowrap}
.dsh-rt-version-kind-label{color:var(--dsw-alias-label-primary);font-size:12px;font-weight:600;line-height:16px}
.dsh-rt-version-time,.dsh-rt-version-msgs{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px}
/* 紧凑行首行的计数（原正文里的 impact 行已并入这里，同一信息不占两行） */
.dsh-rt-version-count{flex:none;color:var(--dsw-alias-state-warning-primary);font-size:11px;line-height:16px}
.dsh-rt-version-files{color:var(--dsw-alias-label-caption);font-size:11px;line-height:16px;overflow:hidden;text-overflow:ellipsis}
/* ---- boundary digest (what): verbatim quotes vs optional AI summary ---- */
.dsh-rt-what-quote{display:flex;align-items:baseline;gap:6px;min-width:0;font-size:11px;line-height:16px;white-space:nowrap;overflow:hidden;overflow-wrap:anywhere}
/* 展开态：引文整段换行显示（折叠态的 nowrap + ellipsis 会把 120 字以内的行也切掉，
   而字符级截断根本看不见 —— 现场反馈「点开也看不到被省略的后半句」）。 */
.dsh-rt-version-open .dsh-rt-what-quote{white-space:normal;overflow:visible;text-overflow:clip}
.dsh-rt-version-open .dsh-rt-what-text{white-space:normal;overflow:visible;text-overflow:clip}
.dsh-rt-what-role{flex:none;color:var(--dsw-alias-label-caption);font-size:11px}
.dsh-rt-what-text{min-width:0;overflow:hidden;text-overflow:ellipsis;font-family:var(--dsw-font-mono)}
.dsh-rt-what-more{flex:none;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px}
/* NEW path = emphasized accent (proposal green) */
.dsh-rt-what-new{border-left:2px solid var(--dsw-alias-state-success-primary);padding-left:6px;background:var(--dsw-alias-state-success-bg);border-radius:0 6px 6px 0;color:var(--dsw-alias-state-success-primary)}
.dsh-rt-what-new .dsh-rt-what-text{color:var(--dsw-alias-state-success-primary);text-decoration:none}
.dsh-rt-what-new-tag{flex:none;font-size:10px;line-height:16px;color:var(--dsw-alias-state-success-primary);font-weight:600}
/* OLD path = muted grey + explicitly void (struck-through quote) */
.dsh-rt-what-old{border-left:2px solid var(--dsw-alias-border-l2);padding-left:6px;color:var(--dsw-alias-label-tertiary);opacity:.72}
.dsh-rt-what-old .dsh-rt-what-text{color:var(--dsw-alias-label-tertiary);text-decoration:line-through}
/* ---- 展开态全文（boundaryFull）：不再截断；超出在框内滚动 ---- */
.dsh-rt-full-box{overflow-y:auto;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;padding:4px 8px;margin-top:2px;min-width:0;font-size:11px;box-sizing:border-box;--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2)}
.dsh-rt-full-label{color:var(--dsw-alias-label-caption);font-size:10px;line-height:16px}
.dsh-rt-full-entry{line-height:18px;color:var(--dsw-alias-label-secondary)}
.dsh-rt-full-role{opacity:.6;margin-right:6px;font-size:10px}
.dsh-rt-full-text{white-space:pre-wrap;word-break:break-word;font-family:var(--dsw-font-mono)}
.dsh-rt-full-note{color:var(--dsw-alias-label-tertiary);font-size:10px;line-height:16px;margin-top:2px}
/* AI summary = its own element, italic + faint background, never mixed with a quote */
.dsh-rt-what-summary{display:flex;align-items:baseline;gap:6px;min-width:0;font-size:11px;line-height:16px;font-style:italic;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-fill-l2);border-radius:6px;padding:0 6px;white-space:nowrap;overflow:hidden}
.dsh-rt-what-summary-tag{flex:none;font-size:10px;line-height:16px;font-weight:600;font-style:normal;color:var(--dsw-alias-label-caption)}
.dsh-rt-what-summary-text{min-width:0;overflow:hidden;text-overflow:ellipsis}
/* ---- outline nesting: level colours (host alias tokens → both themes) ---- */
.dsh-rt-level-1{border-left:3px solid var(--dsw-alias-label-secondary)}
.dsh-rt-level-2{border-left:3px solid var(--dsw-alias-state-warning-primary)}
.dsh-rt-level-3{border-left:3px solid var(--dsw-alias-state-info-primary)}
.dsh-rt-current{border-left:3px solid var(--dsw-alias-state-success-primary)}
.dsh-rt-level-1 .dsh-rt-version-kind-label{color:var(--dsw-alias-label-secondary)}
.dsh-rt-level-2 .dsh-rt-version-kind-label{color:var(--dsw-alias-state-warning-primary)}
.dsh-rt-level-3 .dsh-rt-version-kind-label{color:var(--dsw-alias-state-info-primary)}
.dsh-rt-current .dsh-rt-version-kind-label{color:var(--dsw-alias-state-success-primary)}
.dsh-rt-tree-toggle{position:absolute;left:0;right:0;height:60px;box-sizing:border-box;display:flex;align-items:center;border:1px solid transparent;border-radius:10px;overflow:hidden}
.dsh-rt-tree-btn{color:var(--dsw-alias-label-tertiary);font-size:11px}
/* ---- plain-text row: a boundary with no digest content (quiet rows never
       land in the timeline, so no absolute-positioned quiet row exists) ---- */
.dsh-rt-fallback{position:absolute;left:0;right:0;height:60px;box-sizing:border-box;display:flex;align-items:center;gap:8px;border:1px solid transparent;border-radius:10px;padding:6px 8px;overflow:hidden}
.dsh-rt-plain-text{min-width:0;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* ---- R20/R24: bottom COLLAPSED block of quiet/simple changes ---- */
.dsh-rt-quiet-block{display:flex;flex-direction:column;gap:2px;flex:none;border-top:1px solid var(--dsw-alias-border-l2);padding-top:6px;margin-top:6px;max-height:132px;overflow:hidden}
.dsh-rt-quiet-head{display:flex;align-items:center;background:transparent;border:none;padding:0;cursor:pointer;font:inherit;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-rt-quiet-head:hover{color:var(--dsw-alias-label-secondary)}
.dsh-rt-quiet-list{display:flex;flex-direction:column;gap:1px;overflow-y:auto;min-height:0}
.dsh-rt-quiet-row{display:flex;align-items:center;gap:6px;min-width:0}
.dsh-rt-quiet-row .dsh-rt-plain-text{color:var(--dsw-alias-label-tertiary)}
.dsh-rt-quiet-run{display:flex;flex-direction:column;gap:1px;min-width:0}
.dsh-rt-quiet-run-head{display:flex;align-items:center;gap:6px;min-width:0}
.dsh-rt-quiet-run-head .dsh-rt-plain-text{color:var(--dsw-alias-label-tertiary)}
.dsh-rt-quiet-run-list{display:flex;flex-direction:column;gap:1px;padding-left:14px;min-height:0}
.dsh-rt-quiet-btn{flex:none}
/* ---- R31: the always-visible start line of 「现在的路」 ---- */
.dsh-rt-path-start{display:flex;align-items:baseline;gap:6px;min-width:0}
.dsh-rt-path-start-tag{flex:none;color:var(--dsw-alias-label-caption);font-size:11px;line-height:16px;font-weight:600}
.dsh-rt-path-start-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px}
.dsh-rt-path-start-counts{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px}
.dsh-rt-path-start-summary{display:flex;align-items:baseline;gap:6px;min-width:0;font-size:11px;line-height:16px;font-style:italic;color:var(--dsw-alias-label-secondary)}
.dsh-rt-path-start-summary-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* ---- 「现在的路」fixed bottom block ---- */
.dsh-rt-path{display:flex;flex-direction:column;gap:2px;flex:none;border-top:1px solid var(--dsw-alias-border-l2);padding-top:6px;margin-top:6px;max-height:132px;overflow:hidden}
.dsh-rt-path-list{display:flex;flex-direction:column;gap:1px;overflow-y:auto;min-height:0}
.dsh-rt-path-row{display:flex;align-items:baseline;gap:6px;min-width:0;width:100%;box-sizing:border-box;background:transparent;border:none;border-radius:6px;padding:1px 4px;text-align:left;cursor:pointer;font:inherit}
.dsh-rt-path-row:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dsh-rt-path-n{flex:none;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px}
.dsh-rt-path-q{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-state-success-primary);font-size:11px;line-height:16px}
.dsh-rt-path-arrow{flex:none;color:var(--dsw-alias-label-caption);font-size:11px}
.dsh-rt-path-a{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px}
.dsh-rt-path-empty{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px}
.dsh-rt-plain{overflow:hidden}
.dsh-rt-plain-note{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;flex:none}
.dsh-rt-path-head{display:flex;align-items:center;background:transparent;border:none;padding:0;cursor:pointer;font:inherit;color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:600;line-height:18px;text-align:left}
.dsh-rt-path-head:hover{color:var(--dsw-alias-label-primary)}
.dsh-rt-version-text{color:var(--dsw-alias-label-secondary);font-size:11px;line-height:15px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-rt-version-actions{flex:none;display:inline-flex;gap:4px;opacity:0;transition:opacity .1s}
.dsh-rt-version:hover .dsh-rt-version-actions{opacity:1}
.dsh-rt-chip-danger{color:var(--dsw-alias-state-error-primary)}
.dsh-rt-chip-danger:hover{color:var(--dsw-alias-state-error-primary)}
.dsh-rt-modal-card{display:flex;flex-direction:column;gap:8px;box-sizing:border-box;border-radius:14px;border:1px solid var(--dsw-alias-border-l2,#555);background:var(--dsw-alias-bg-base,#151517);padding:14px 16px;width:min(520px,calc(100vw - 32px));max-height:min(80vh,640px);box-shadow:0 12px 44px rgba(0,0,0,.5);color:var(--dsw-alias-label-primary,#eee);font-size:13px;line-height:20px}
.dsh-rt-modal-title{display:flex;align-items:center;gap:8px;color:var(--dsw-alias-label-primary);font-size:13px;font-weight:600;line-height:20px}
.dsh-rt-modal-sub{color:var(--dsw-alias-label-tertiary);font-size:11px;font-weight:400}
.dsh-rt-modal-body{display:flex;flex-direction:column;gap:6px;overflow-y:auto;min-height:0}
.dsh-rt-modal-line{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.dsh-rt-modal-files{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:2px;max-height:160px;overflow-y:auto}
.dsh-rt-modal-files li{display:flex;gap:8px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.dsh-rt-art-restore{color:var(--dsw-alias-state-success-primary);flex:none}
.dsh-rt-art-delete{color:var(--dsw-alias-state-error-primary);flex:none}
.dsh-rt-art-skip{color:var(--dsw-alias-label-caption);flex:none}
.dsh-rt-art-path{font-family:var(--dsw-font-mono);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-rt-modal-scope{display:flex;flex-direction:column;gap:4px}
.dsh-rt-modal-buttons{display:flex;justify-content:flex-end;gap:8px;flex:none}
.dsh-rt-confirm{background:var(--dsw-alias-state-error-primary)}
.dsh-rt-fork-badge-code{font-family:var(--dsw-font-mono);font-size:12px;font-weight:600;line-height:16px;color:var(--dsw-alias-state-info-primary);flex:none}
/* 关闭守卫:运行中横幅 / A 明细模态 / 放行提示(独立于会话视图) */
.dsh-rt-file-mark{flex:none;margin-left:6px;padding:0 6px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-state-info-primary);font-size:11px;line-height:16px}
.dsh-rt-ck-more{display:flex;justify-content:center;padding:6px 0}
.dsh-rt-modal-risk{color:var(--dsw-alias-state-warning-primary)}
.dsh-rt-pending{flex:none;margin-left:6px;padding:0 6px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-state-warning-primary);font-size:11px;line-height:16px}
/* ---------------------------------------------------------------------------
 * Delete confirmation + assistant-reply editing.
 * The dialog is mounted on the frame-wide shell.overlay slot, never inside the
 * hover-revealed action row (that row fades its subtree with opacity, which
 * would also fade a fixed-position descendant).
 * ------------------------------------------------------------------------- */
.dsh-rt-dialog-scrim{position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;padding:16px;pointer-events:auto}
.dsh-rt-dialog{background:var(--dsw-alias-bg-elevated,#202020);border:1px solid var(--dsw-alias-border-l2,#555);border-radius:14px;max-width:min(480px,calc(100vw - 32px));padding:16px 18px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary,#eee);box-shadow:0 12px 44px rgba(0,0,0,.5);display:flex;flex-direction:column;gap:10px}
.dsh-rt-dialog-title{font-weight:700;font-size:14px}
.dsh-rt-dialog-body{color:var(--dsw-alias-label-secondary,#bbb)}
.dsh-rt-dialog-hint{color:var(--dsw-alias-label-tertiary,#999);font-size:11px;line-height:16px}
.dsh-rt-dialog-actions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px}
.dsh-rt-dialog-btn{height:32px;box-sizing:border-box;cursor:pointer;border-radius:999px;padding:0 16px;font:inherit;font-size:13px;line-height:30px;border:1px solid var(--dsw-alias-border-l2,#555);background:transparent;color:var(--dsw-alias-label-secondary,#bbb)}
.dsh-rt-dialog-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08))}
.dsh-rt-dialog-btn:disabled{opacity:.4;cursor:default}
.dsh-rt-dialog-btn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.dsh-rt-dialog-btn-danger{border-color:var(--dsw-alias-state-warning-primary,#c66);color:var(--dsw-alias-state-warning-primary,#c66)}
.dsh-rt-dialog-btn-danger:hover:not(:disabled){background:rgba(204,102,102,.12)}
.dsh-rt-dialog-btn-primary{border-color:transparent;background:var(--dsw-alias-button-info-fill);color:#fff}
.dsh-rt-dialog-btn-primary:hover:not(:disabled){background:var(--dsw-alias-button-info-hover,var(--dsw-alias-button-info-fill))}
/* Assistant-reply editor: one row per element, each with a keep checkbox. */
.dsh-rt-reply-editor{width:min(720px,92%);box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-elevated);border-radius:14px;padding:12px 14px;display:flex;flex-direction:column;gap:10px;margin-left:auto}
.dsh-rt-reply-editor-head{display:flex;align-items:center;justify-content:space-between;gap:10px}
.dsh-rt-reply-editor-title{font-weight:600;font-size:13px;color:var(--dsw-alias-label-primary)}
.dsh-rt-reply-toggle{flex:none;height:24px;box-sizing:border-box;cursor:pointer;border-radius:999px;padding:0 10px;font:inherit;font-size:11px;line-height:22px;border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-secondary)}
.dsh-rt-reply-toggle:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08))}
.dsh-rt-reply-toggle:disabled{opacity:.4;cursor:default}
.dsh-rt-reply-editor-body{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px}
.dsh-rt-reply-blocks{display:flex;flex-direction:column;max-height:min(420px,60vh);overflow-y:auto}
.dsh-rt-reply-element{display:flex;flex-direction:column;gap:6px;margin-top:18px}
.dsh-rt-reply-element:first-child{margin-top:6px}
.dsh-rt-reply-element-head{display:flex;align-items:center;gap:8px;min-height:18px}
.dsh-rt-reply-element-label{flex:none;font-weight:600;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.dsh-rt-reply-leader{flex:1;height:1px;border-bottom:1px dotted var(--dsw-alias-border-l2);opacity:.7}
.dsh-rt-reply-check{flex:none;margin:0;width:14px;height:14px;accent-color:var(--dsw-alias-state-business-primary);cursor:pointer}
.dsh-rt-reply-textarea{resize:none;width:100%;box-sizing:border-box;color:var(--dsw-alias-label-primary);background:transparent;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;outline:none;padding:6px 8px;font:inherit;font-size:13px;line-height:20px;min-height:64px}
.dsh-rt-reply-textarea:focus{border-color:var(--dsw-alias-state-business-primary)}
.dsh-rt-reply-textarea[data-keep='0']{opacity:.45}
.dsh-rt-reply-preview{margin:0;padding:6px 8px;border:1px dashed var(--dsw-alias-border-l2);border-radius:8px;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dsh-rt-reply-preview[data-keep='0']{opacity:.45;text-decoration:line-through}
.dsh-rt-reply-thumb{max-width:100%;max-height:120px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;object-fit:contain}
.dsh-rt-reply-editor-actions{display:flex;justify-content:flex-end;align-items:center;gap:8px}
.dsh-rt-edited-reply{display:flex;flex-direction:column;gap:6px;padding:2px 0}
.dsh-rt-modal-card-wide{width:min(760px,calc(100vw - 32px));max-height:min(84vh,720px);min-height:min(440px,80vh)}
.dsh-rt-modal-head{display:flex;align-items:center;gap:8px;flex:none}
.dsh-rt-modal-head .dsh-rt-modal-title{flex:1}
.dsh-rt-modal-close{flex:none}
.dsh-rt-audit-body{display:flex;flex-direction:column;gap:12px;overflow-y:auto;min-height:0;flex:1 1 auto}
.dsh-rt-audit-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}
.dsh-rt-stat{border:1px solid var(--dsw-alias-border-l2);border-radius:10px;padding:6px 8px;background:var(--dsw-alias-bg-elevated);display:flex;flex-direction:column;gap:1px;min-width:0}
.dsh-rt-stat-value{font-size:15px;font-weight:600;color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums}
.dsh-rt-stat-label{font-size:11px;color:var(--dsw-alias-label-tertiary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dsh-rt-audit-stats>.dsh-rt-stat:nth-child(4n+3):last-child{grid-column:span 2}
.dsh-rt-audit-section{display:flex;flex-direction:column;gap:6px;border-top:1px solid var(--dsw-alias-border-l2);padding-top:10px}
.dsh-rt-audit-section-title{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary)}
.dsh-rt-command-row{display:flex;align-items:baseline;gap:8px;font-size:12px;line-height:18px}
.dsh-rt-command-text{font-family:var(--dsw-font-mono);color:var(--dsw-alias-label-primary);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1}
.dsh-rt-command-count{color:var(--dsw-alias-label-tertiary);flex:none;font-variant-numeric:tabular-nums}
.dsh-rt-call-list{display:flex;flex-direction:column;gap:4px}
.dsh-rt-call{display:flex;flex-direction:column;gap:2px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;padding:6px 8px;min-width:0}
.dsh-rt-call-head{display:flex;align-items:baseline;gap:8px;font-size:12px;line-height:18px;min-width:0}
.dsh-rt-call-name{color:var(--dsw-alias-state-info-primary);flex:none}
.dsh-rt-call-command{font-family:var(--dsw-font-mono);color:var(--dsw-alias-label-primary);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1}
.dsh-rt-call-size{color:var(--dsw-alias-label-tertiary);flex:none;font-variant-numeric:tabular-nums}
.dsh-rt-call-preview{font-family:var(--dsw-font-mono);font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;word-break:break-word;max-height:48px;overflow:hidden}
.dsh-rt-call-output{font-family:var(--dsw-font-mono);font-size:11px;line-height:16px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-elevated);border-radius:8px;padding:6px 8px;max-height:220px;overflow:auto;white-space:pre-wrap;word-break:break-word}
.dsh-rt-call-toggle{align-self:flex-start}
.dsh-rt-audit-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dsh-rt-min-size{width:88px}
.dsh-rt-audit-note{font-size:11px;color:var(--dsw-alias-label-tertiary)}
.dsh-rt-files-body{display:flex;gap:12px;min-height:0;flex:1 1 auto;overflow:hidden}
.dsh-rt-files-list{flex:0 0 230px;display:flex;flex-direction:column;gap:2px;overflow-y:auto;border-right:1px solid var(--dsw-alias-border-l2);padding-right:8px;min-height:0}
.dsh-rt-file-item{cursor:pointer;border:none;background:transparent;text-align:left;font:inherit;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);padding:4px 6px;border-radius:8px;display:flex;flex-direction:column;gap:1px;min-width:0}
.dsh-rt-file-item:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dsh-rt-file-item[data-active='1']{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dsh-rt-file-path{font-family:var(--dsw-font-mono);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-rt-file-meta{font-size:11px;color:var(--dsw-alias-label-tertiary)}
.dsh-rt-files-main{flex:1 1 auto;display:flex;flex-direction:column;gap:8px;min-width:0;min-height:0}
.dsh-rt-version-list{display:flex;flex-direction:column;gap:2px;max-height:200px;overflow-y:auto}
.dsh-rt-version-head,.dsh-rt-version-pick{display:grid;grid-template-columns:56px 56px minmax(0,1fr) auto;gap:8px;align-items:center;padding:2px 6px}
.dsh-rt-version-head{font-size:11px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.dsh-rt-version-pick{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);border-radius:8px}
.dsh-rt-version-pick:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dsh-rt-version-radio{accent-color:var(--dsw-alias-state-business-primary);margin:0;flex:none}
.dsh-rt-version-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-rt-version-meta{color:var(--dsw-alias-label-tertiary);font-size:11px;text-align:right}
.dsh-rt-diff{display:flex;flex-direction:column;font-family:var(--dsw-font-mono);font-size:11px;line-height:16px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;overflow:auto;max-height:320px;min-height:80px}
.dsh-rt-diff-line{display:flex;gap:8px;padding:0 8px;white-space:pre-wrap;word-break:break-word}
.dsh-rt-diff-line[data-op='add']{background:rgba(64,160,96,.16);color:var(--dsw-alias-state-success-primary)}
.dsh-rt-diff-line[data-op='del']{background:rgba(200,80,80,.16);color:var(--dsw-alias-state-error-primary)}
.dsh-rt-diff-sign{flex:none;width:10px;color:var(--dsw-alias-label-tertiary)}
.dsh-rt-diff-summary{display:flex;gap:10px;font-size:11px;color:var(--dsw-alias-label-tertiary)}
.dsh-rt-diff-add{color:var(--dsw-alias-state-success-primary)}
.dsh-rt-diff-del{color:var(--dsw-alias-state-error-primary)}
`
