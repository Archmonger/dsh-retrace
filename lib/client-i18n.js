/**
 * dsh-simple-chat-edit — client i18n dictionaries + operation-failure copy.
 *
 * Split out of lib/client.js (the published tree enforces a per-file byte
 * limit). The plugin export surface is unchanged: lib/client.js imports and
 * re-exports every name declared here.
 */
/** Simplified Chinese dictionary (key-set source of truth). */
export const zh = {
  // The "Edit" entry expands the inline editor at this message (nothing is submitted at once); only after
  //   the user confirms does it restart from this message (behavior semantics unchanged: the send button is
  //   still "Resend (restart from here)"). English says the same (Edit).
  'action.edit': '编辑',
  'action.editAria': '编辑这条消息',
  // Delete is destructive (this message and everything after it leave the conversation) ⇒ the button only
  //   opens the confirmation; the request goes out after confirming. Say "delete" plainly: no more talk of
  //   "archiving". The original content really is still there and can really be recovered, so keep one
  //   genuinely working alternative — the "Restore display" button on this marker.
  // Pause the in-flight turn before deleting: confirm clicked mid-run shows the pausing hint first; pause
  //   failure/timeout must also have visible copy (never silent).
  'action.recallPausing': '正在暂停当前运行…',
  'action.recallPauseFailed': '未能暂停当前运行，已继续删除',
  'action.recallPauseTimeout': '等待暂停超时，已继续删除',
  'action.regenerate': '重新生成',
  'action.send': '发送',
  // Resend's main semantics = restart from here (re-edit and send); what follows is a new timeline branch:
  //   `action.sendOnlyThis` is **no longer a side-by-side button** — it is the fallback action that appears in
  //   the error copy only after the restart is refused by the guard/write path (replaces only this message and
  //   its reply; everything after stays as is).
  'action.sendOnlyThis': '仅改文本（保留后续）',
  'action.sendOnlyThisHint': '只替换本条及其回复，后面的对话原样保留（不进入新的时间线分支）',
  'action.sendFromHere': '重发（从这条重开）',
  'action.sendFromHereHint': '重发即重开：本条及其后将被替换／隐藏，后续进入新的时间线分支。范围过大时守卫会拒绝，届时错误提示里会给出「仅改文本（保留后续）」。',
  // Edit-and-resend sends text only: the original message's images don't ride along with the new prompt ⇒ they
  //   were put back in the composer (draft bar); the user is told to send again to include them.
  'action.reopenBlocked': '本条及其后范围过大／被守卫拒绝，无法一并重开。若只是想改这段文字，可用兜底动作：',
  'error.rollbackGuide': '本次改写范围过大（大会话不支持整体重写）：本条及其后无法一并替换。请改用下方出现的「仅改文本（保留后续）」，或先新建会话再重开。',
  'action.cancel': '取消',
  // Delete/edit actions on each message (user messages and assistant replies each have their own entry).
  'action.delete': '删除消息',
  'action.deleteAria': '删除这条消息',
  'action.editReply': '编辑回复',
  'action.editReplyAria': '编辑这条回复',
  'delete.title': '删除消息',
  'delete.body': '这条消息将从模型上下文与可见对话中移除。删除后会留下编辑历史读档点，之后可以在「编辑管理」里点「撤销删除」把消息放回来。',
  'delete.onlyThis': '仅删除此消息',
  'delete.fromHere': '删除此处及之后的历史',
  'delete.fromHereHint': '会移除这条消息之后的全部对话内容；同样可以在「编辑管理」里撤销。',
  'delete.failed': '删除失败，请重试。',
  'edit.largeTitle': '从此处重新开始？',
  'edit.largeBody': '这次编辑会从对话中移除 {n} 条消息。',
  'edit.largeHint': '被替换的内容会留下编辑历史读档点，之后可通过「编辑管理 → 撤销删除」找回。',
  'edit.largeConfirm': '从此处重新开始',
  'edit.largeFailed': '编辑失败，请重试。',
  'edit.capacityTitle': '这段历史放不进模型窗口',
  'edit.capacityBody': '这次编辑之后仍保留约 {tokens} tokens 的历史，而当前模型的窗口只有 {window} tokens。发送请求时上游很可能会直接拒绝（400）。',
  'edit.capacityHint': '先删掉更早的消息（或编辑更早的一条消息）能让请求装进窗口；也可以强行继续。',
  'edit.capacityConfirm': '仍然继续',
  'edit.capacityFailed': '请求被上游拒绝，历史未改变。',
  'replyEdit.title': '编辑回复',
  'replyEdit.body': '勾选要保留的元素，取消勾选即删除；工具调用只能删除，不能保留。保存后这一轮会被真正重写：旧回复与本轮的所有步骤都离开模型上下文。',
  'replyEdit.empty': '至少保留一个元素。',
  'replyEdit.text': '正文',
  'replyEdit.reasoning': '思考过程',
  'replyEdit.toolCall': '工具调用',
  'replyEdit.image': '图片',
  'replyEdit.other': '其他内容',
  'replyEdit.keepHint': '取消勾选即删除',
  'replyEdit.selectAll': '全选',
  'replyEdit.unselectAll': '取消全选',
  'replyEdit.save': '保存',
  'replyEdit.failed': '保存失败，请重试。',
  'ring.prev': '上一分支',
  'ring.next': '下一分支',
  'ring.label': '第 {current} 分支，共 {total} 分支',
  // Branch view (version ring switches the conversation view, read-only):
  'branch.readonly': '只读视图：正在查看历史分支，编辑与发送已停用',
  'branch.backToLatest': '返回最新分支',
  // The op='edit' notice copy switches to the same "Resend" wording.
  'marker.edit': '已重发此消息（本条及其后重开），对话从新消息继续',
  'marker.regenerate': '已重新生成回复',
  // Hint for the rollback marker: this key was missing before and the op fell through to the 'edit' fallback,
  //   so the UI wrongly showed "edited this message and resent it". Rollback semantics = the surface rewinds to
  //   that readpoint (like delete/edit, the replaced later nodes are hidden).
  'marker.restore': '已回退到该档位',
  'marker.originalLabel': '原输入',
  'marker.referenceHint': '点击展开查看原提问（仅作对照，不会进入模型上下文）',
  'marker.degradedHint': '此操作涉及大范围对话，为保护历史未隐藏内容（日志完好）。',
  // The alternative action changed — the `hideShadowed` switch was dropped in 0.4.120; the
  //   "Settings → General → hide by marker" copy is a **dead end**. The real alternative = the "Restore
  //   display" button on the marker row.
  // Undo delete (0.4.124) — notice copy / button / status for cancelling a marker. zh/en paired.
  'marker.unhideAction': '恢复显示',
  'marker.unhiding': '恢复中…',
  'marker.unhideHint': '把这枚标记隐藏的内容重新显示出来（只改界面显示：日志只增不减，模型上下文不变）',
  'marker.restored': '已恢复显示（仅显示）',
  // True restore (0.4.126) — log-level undo: puts the deleted content back on the **model surface**; the
  //   edit/resend/delete entries come back to life. The difference from "Restore display" (the former only
  //   changes the UI, the latter rewrites the log) must be written next to the button, or users can't tell
  //   them apart.
  'marker.trueRestoring': '真正恢复中…',
  'marker.trueRestoreReload': '日志已改写：已下发重读信号，本会话视图当场重载，恢复后的内容重新可见（模型面已放回）。若界面仍是旧视图，请刷新页面（或重开该会话）。',
  'error.unshadowHeld': '会话文件正被其他进程持有：请先关闭占用它的进程再恢复。',
  'error.unshadowRunning': '该会话有在途轮次：请先停止当前回复（点停止按钮/等它停稳）再恢复。',
  'error.unshadowReshadowed': '该区间已被更晚的标记重新遮蔽：请先真正恢复更晚那枚标记，再恢复这一枚。',
  'error.unshadowUnavailable': '当前宿主未装配「真正恢复」能力（需要宿主侧注入日志手术面）。',
  'error.unshadowLsof': '无法确认会话文件是否被占用（lsof 不可用）：为安全起见拒绝执行。',
  'marker.t1Broken': '编辑已生效；此标记会使本会话的 /compact 失效。离线清理：关闭会话后运行 dsh-log-contract fix --drop-turnnull（编辑外观会回退为原始内容）。',
  'options.stopOnEdit': '编辑提交后停止进行中的对话',
  'options.stopOnEditDesc': '开启后，提交编辑会先停止正在进行的回复，再重新发送；关闭则直接提交，不等待停止。',
  'options.showOriginalInput': '编辑后显示原提问对照',
  'options.versioning': '编辑管理与产物快照',
  'options.versioningDesc': '开：每次删除/编辑自动存一档（消息与触碰文件），提供编辑管理列表与产物回退；关：仅回退上下文，不存档、不追踪产物（最省资源）。',
  'options.git': '启用 git 集成',
  'options.gitDesc': '开：工作区是 git 仓库时用 git 记录与回退（不自动提交、不动你的分支），非仓库可在时间线里一键启用；关：一律用内置快照（存于插件数据目录），不触碰工作区 git 状态，功能等价。',
  'timeline.open': '时间线',
  'timeline.openAria': '打开会话时间线',
  'timeline.title': '编辑管理',
  // Concept explanation (persistent subtitle): say clearly "what it is + what you can do with it", no jargon pile-up.
  'timeline.intro': '这里是你会话的改动记录：每次删除 / 编辑 / 重新生成前，原来的内容都会存一档。共 {total} 次（已显示 {shown}）。点任一条可展开看当时的原话。',
  'view.simpleChatEdit': '编辑管理',
  'timeline.refresh': '刷新',
  'badge.hint': '会话标识由会话唯一 id 确定性导出，永不变（标题会变）。',
  'timeline.close': '关闭',
  'timeline.empty': '还没有编辑记录。删除 / 编辑 / 重新生成会自动存一条记录。',
  'timeline.loading': '加载中…',
  'timeline.error': '时间线加载失败',
  'timeline.kind.recall': '删除',
  'timeline.kind.delete': '删除',
  'timeline.kind.edit': '重发',
  'timeline.kind.regenerate': '重新生成',
  'timeline.kind.restore': '恢复',
  'timeline.kind.compaction': '压缩',
  'timeline.kind.replace': '替换',
  'timeline.messages': '当时共 {count} 条消息',
  'timeline.files': '产物变更：{created} 增 / {modified} 改 / {deleted} 删',
  'timeline.filesNone': '无产物变更',
  // Per-row fallback explanation of "why this happened" (when markerText exists, its original-text summary shows first).
  'timeline.why.recall': '丢弃此后的消息，对话从这一点重新继续。',
  'timeline.why.edit': '这条消息被改写后重新发送，原问法保留为对照。',
  'timeline.why.regenerate': '这条回复被重新生成，原回复退出对话。',
  'timeline.why.restore': '对话回退到这一档的状态。',
  'timeline.why.compaction': '此处压缩了较早的上下文。',
  'timeline.why.replace': '此处发生一次替换，旧内容退出对话。',
  'timeline.why.delete': '这段消息被从对话中删除；在这条读档点上可以撤销这次删除。',
  // Undo delete (unshadow read-back): inline button + confirm dialog copy.
  'revert.chip': '撤销删除',
  'revert.chipHint': '把这条删除移走的内容放回会话（只有会话空闲时可撤销）。',
  'revert.title': '撤销删除',
  'revert.desc': '把这次删除移走的 {count} 条内容放回会话。',
  'revert.idleNote': '只有会话空闲（没有正在生成的回复、没有排队消息）时才能撤销。',
  'revert.reloadNotice': '删除标记会立即失效；内容要等重新打开这个会话（或刷新页面）后才回来——宿主没有热重载接口。',
  'revert.confirm': '撤销删除',
  'revert.done': '已把 {count} 条内容放回。重新打开这个会话即可看到。',
  'revert.already': '这条删除此前已撤销过，没有重复写入。',
  'revert.failed': '撤销失败，请重试。',
  'revert.doneClose': '关闭',
  'what.fullTruncated': '内容超长，超出部分已省略显示。',
  'timeline.preview': '回退预览',
  'timeline.restoreTo': '回到这一档',
  'timeline.previewDesc': '将回到「{kind}」时的那一档（{version}）。',
  'timeline.contextOnly': '仅对话',
  'timeline.contextOnlyDesc': '移除这一档之后的消息（日志审计痕迹保留）',
  'timeline.artifactsOnly': '仅产物',
  'timeline.artifactsOnlyDesc': '把这一档触碰的文件恢复到当时的內容',
  'timeline.both': '两者',
  'timeline.bothDesc': '先回退对话，再回退产物',
  'timeline.messagesRemoved': '将移除 {count} 条消息',
  'timeline.noChanges': '当前已在这一档，无变化',
  'timeline.artifactsList': '将变更的文件（{count}）',
  // R34: the second confirmation must list the impact details (file count + breakdown).
  'timeline.artifactsImpact': '将改动或删除 {count} 个文件（见下列明细）',
  'timeline.artifact.restore': '恢复',
  'timeline.artifact.delete': '删除',
  'timeline.artifact.skip': '跳过',
  'timeline.confirm': '确认回退',
  'timeline.cancel': '取消',
  // Unified restore list (readpoints + checkpoint preimages)
  'timeline.kind.preimage': '操作前快照',
  'restore.orderHint': '最近的改动在最上面',
  'restore.loadMore': '加载更多',
  // P2-a readpoint skeleton / search / multi-select export: copy describes usage only.
  'restore.groupTurn': '第 {turn} 轮 · {count} 条',
  'restore.searchPlaceholder': '搜索轮次或关键词',
  'restore.kindAll': '全部',
  'restore.selectAll': '全选',
  'restore.exportSelected': '导出 {count} 条',
  // Manage Edits audit (replaces the deleted retrace CLI): stats / command search / tool-output export.
  'audit.open': '审计',
  'audit.title': '工具调用审计',
  'audit.close': '关闭',
  'audit.loading': '读取审计…',
  'audit.failed': '审计读取失败：{message}',
  'audit.stats.calls': '调用',
  'audit.stats.results': '结果',
  'audit.stats.paired': '配对',
  'audit.stats.orphans': '孤儿',
  'audit.stats.pairingRate': '配对率',
  'audit.stats.outputBytes': '输出字节',
  'audit.stats.commands': '命令种类',
  'audit.topTitle': '命令分布（前 15）',
  'audit.commandNone': '(无命令)',
  'audit.searchTitle': '按命令搜索',
  'audit.searchPlaceholder': '命令正则，如 git|npm',
  'audit.search': '搜索',
  'audit.searching': '搜索中…',
  'audit.searchEmpty': '没有匹配的调用',
  'audit.searchTotal': '匹配 {matched} / 共 {total} 次调用',
  'audit.expand': '查看输出',
  'audit.collapse': '收起输出',
  'audit.noOutput': '无配对输出',
  'audit.exportTitle': '导出工具输出',
  'audit.minSize': '最小输出字节',
  'audit.export': '导出 zip',
  'audit.exporting': '导出中…',
  'audit.exported': '已导出 {count} 条（{bytes} 字节）',
  'audit.exportTruncated': '（{count} 条超限截断）',
  'audit.exportEmpty': '没有可导出的输出',
  // File versions / diff (replaces CLI file-history / file-diff).
  'files.open': '文件',
  'files.title': '文件版本',
  'files.close': '关闭',
  'files.empty': '本会话还没有文件写入记录',
  'files.versions': '{count} 个版本',
  'files.versionRow': 'v{n} · {kind} · {size} 字符',
  'files.base': '基准',
  'files.compare': '对比',
  'files.versionColumn': '版本',
  'files.sizeColumn': '大小 · 时间',
  'files.diffTitle': '{from} → {to}',
  'files.added': '+{count}',
  'files.removed': '−{count}',
  'files.same': '无差异',
  'files.selectTwo': '选择两个版本查看差异',
  'files.singleVersion': '只有一个版本，无可对比',
  'files.loading': '读取文件历史…',
  'files.failed': '文件历史读取失败：{message}',
  'files.diffFailed': '差异读取失败：{message}',
  'files.truncated': '差异过长，已截断显示',
  'restore.emptyFiltered': '没有匹配的记录',
  'restore.preimageLine': '操作前快照 · {count} 个文件',
  'restore.fileMark': '可回退文件',
  'restore.fileMarkHint': '该条目带文件前像，回档时一并恢复文件',
  'restore.rollback': '回档…',
  'restore.jump': '回到会话',
  'restore.export': '导出另存为',
  'restore.previewTitle': '回档预览',
  'restore.previewDesc': '第 {round} 轮 · {kind}',
  'restore.messages': '将把会话回档到该轮（{count} 条消息）',
  'restore.noContext': '会话无需回退',
  'restore.filesImpact': '涉及 {count} 个文件',
  'restore.noFiles': '该条目没有文件前像，只回退会话。',
  'restore.noFileSnapshot': '该档无文件快照（只能仅对话）。',
  'restore.risk': '回退后当前文件将被覆盖，建议先导出备份。',
  'restore.hostTooOld': '宿主版本过旧，请升级并重启（列表将不含检查点前像，回档仅限既有读档点）。',
  'restore.pendingNotice': '该档前像尚未完成，仅能回退对话。',
  'restore.pendingHint': '该档的前像记录尚未完成（操作未提交）',
  'restore.confirm': '确认回档',
  'restore.busy': '正在回档…',
  'restore.outcomeTitle': '回档结果',
  'restore.done': '回档完成',
  // Checkpoints (pre-operation snapshots) — Batch3 restore UI
  'checkpoint.title': '编辑管理（操作前快照）',
  'checkpoint.empty': '暂无检查点。恢复到操作前时，会先保存当前状态。',
  'checkpoint.loadFailed': '检查点加载失败：{message}',
  'checkpoint.files': '{count} 个文件',
  'checkpoint.restore': '恢复…',
  'checkpoint.conversationOnly': '仅恢复会话…',
  'checkpoint.pending': '未完成的操作',
  'checkpoint.filesUnavailable': '文件快照已过期',
  'checkpoint.previewTitle': '恢复检查点',
  'checkpoint.previewDesc': '前像 {version}',
  'checkpoint.messages': '会话将回退到这一检查点（{count} 条消息）',
  'checkpoint.noContext': '会话无需回退',
  'checkpoint.filesImpact': '涉及 {count} 个文件',
  'checkpoint.noFiles': '没有文件改动',
  'checkpoint.action.restore': '恢复',
  'checkpoint.action.delete': '删除（操作前不存在）',
  'checkpoint.action.skip': '跳过',
  'checkpoint.cancel': '取消',
  'checkpoint.confirm': '确认恢复',
  'checkpoint.busy': '正在恢复…',
  'checkpoint.expired': '快照已过期，请重新预览',
  'checkpoint.repreview': '重新预览',
  'checkpoint.retry': '重新预览并重试',
  'checkpoint.resultTitle': '恢复结果',
  'checkpoint.complete': '恢复完成',
  'checkpoint.partial': '部分文件未完成，可重试',
  'checkpoint.unsupported': '当前环境不支持安全删除，该文件保持不动',
  'checkpoint.status.restored': '已恢复',
  'checkpoint.status.deleted': '已删除',
  'checkpoint.status.skipped': '已跳过',
  'checkpoint.status.failed': '失败',
  'checkpoint.status.unsupported': '不支持',
  'checkpoint.kind.restore': '操作前快照',
  'checkpoint.kind.input': '输入前快照',
  'checkpoint.close': '关闭',
  'timeline.busy': '回退中…',
  'timeline.detail': '详情',
  'timeline.jump': '跳转',
  'timeline.jumpFailed': '该记录在较远的过去（超出自动加载预算），无法直接定位。请向上滚动加载更早消息后重试；或用「详情」查看它当时的事件原文。',
  'timeline.doctorWarn': '该会话含 {count} 个编辑/删除标记；执行压缩（/compact）前建议先清理，否则压缩可能失败。',
  'timeline.gitRepo': 'git 仓库',
  'timeline.gitHead': '提交 {hash}',
  'timeline.gitDirty': '工作区有未提交改动',
  'timeline.gitInit': '启用 git 编辑历史管理',
  'timeline.gitInitDesc': '在工作区执行 git init（仅添加 .gitignore 与一个基线提交），回退将优先使用 git。',
  'timeline.gitInitConfirm': '确定要初始化 git 吗？',
  'error.generic': '操作失败，请重试',
  'error.busy': '请先停止当前回复再操作',
  // Rollback failures are never silent again (preview + confirm): the raw error is kept for diagnosis.
  'error.rollbackPreview': '回档预览失败：{message}',
  'error.rollback': '回档失败：{message}',
  // Host errors are no longer passed through verbatim (it used to be the English "no longer part of the active
  //   conversation" — misreporting "submitting" as "no longer in the active conversation"). Localized by code:
  'error.targetShadowed': '该消息位于已折叠块(历史只读):展开该块后编辑,或追加新消息修订；也可用「恢复」（unshadow，⚠ 会重写历史副本）把区间放回模型面后再删除/编辑',
  'error.messagePending': '消息生成中,完成后可编辑',
  // Two new host error codes (message-not-found / span-replay-failed) + contract violations use the generic copy
  'error.messageNotFound': '目标消息不在会话日志中(可能已删除或消息 id 无效)',
  'error.spanReplayFailed': '遮蔽范围计算失败(内部错误):会话日志重放异常,请重试或反馈该会话',
  // Concept explanation (persistent subtitle): say clearly "what it is + what you can do with it".
  // Human-readable legend for the inline type icons (context rows only carry type info; the legend explains them).
  // Boundary summary (what): verbatim original text and AI summary render separately (each as its own element).
  'what.summaryTag': '摘要',
  'what.more': '另有 {count} 条',
  'what.compacted': '宿主压缩了上下文（与本次回退无关），原文已不在日志里',
  'what.currentLabel': '延续',
  'what.oldVoid': '已丢弃',
  // Wording for the second line: no more saying "discarded", and no more exposing the raw seq.
  'what.oldLabel': '原来的内容：',
  'what.role.unknown': '旧内容',
  // Role wording in the row switched to the user's perspective (the user's own words: "this round's input").
  'what.role2.user': '这一轮的输入',
  'what.role2.assistant': '助手的回复',
  'what.role2.tool': '工具输出',
  'what.role2.unknown': '原内容',
  // "Now this one" — the reader sees it first, then the copy it replaced (reading order ①→②→③)
  'what.nowLabel': '现在这条：',
  'what.resentSame': '内容未改，重新发送；原来的内容：',
  // issue #7: clean up the old prefixes that earlier versions wrote into titles (renames titles only, never
  //   touches session content; idempotent)
  'title.clean': '清理',
  'title.cleanHint': '去掉历史版本写进会话标题的「[谱系标识]」前缀。插件加载时已自动清理过；这个按钮用于手动重跑（只改标题，不动会话内容；可重复执行）',
  'title.cleanConfirm': '确认清理会话标题中的旧前缀？只重命名标题，会话内容一律不改。',
  'title.cleaning': '清理中…',
  'title.cleanDone': '已扫描 {scanned} 个会话，清理 {restored} 个标题，跳过 {skipped} 个（无前缀）',
  'title.cleanFailedCount': '，失败 {failed} 个',
  'title.cleanPending': '；另有 {pending} 个未驻留会话（打开该会话后再点一次即可清理）',
  'title.cleanError': '清理失败：{message}',
  // P1 (2026-11-12): a delete **does have** originals — it just has no "new content"; when originals exist,
  //   say clearly "how many were removed" instead of titling the row "no new counterpart" (on a live machine
  //   47/64 rows wore that line and read like a misjudgment).
  'what.recallRemoved': '删除移除了 {count} 条（原文见下）',
  'what.noNewRecall': '这条没有新的对应内容（删除后由后续输入继续）',
  'what.noNewMissing': '这条对应的新内容已不在日志里',
  'what.role.user': '你发送的消息',
  'what.role.assistant': '助手生成的回复',
  'what.role.tool': '工具执行结果',
  'what.discarded': '这次改动丢弃了 {count} 条消息',
  // Compact rows (two lines): the count moves to the first line; the body keeps only one content row by default.
  'what.countShort': '换掉了 {count} 条',
  'row.expand': '明细',
  'row.collapse': '收起',
  // Nested outline / quiet changes / current path
  'tree.moreLevels': '还有 {count} 层',
  'tree.changes': '这一档里还有 {count} 次改动',
  'tree.collapse': '收起',
  // Deep entries: one click opens one level (no longer a dead end).
  'tree.deepen': '点一次开一层',
  // Floating collapse entry inside the expanded level (collapse without scrolling to the bottom)
  'timeline.collapseHint': '▾ 收起：{label}',
  'timeline.collapseHintTitle': '收起这一档（不用滚到底部）',
  'quiet.note': '（无输出、无产物变化）',
  // R20: quiet changes don't occupy the main timeline; they collapse into a plain-text block at the bottom.
  'quiet.blockTitle': '简单改动（{count} 次）',
  // R24: only ≥2 consecutive changes merge into one row (expandable); a single change is not merged and is directly visible.
  'quiet.merged': '连续 {count} 次改动',
  'quiet.expand': '▸ 展开',
  // R22: the quiet-change action = pure navigation (jump to the latest message), not a rollback.
  'quiet.jumpLatest': '跳到最新对话',
  // Live-machine finding: the host's own surface replacements are not user changes — filtered out; the count is reported honestly.
  'host.replacements': '另有 {count} 条宿主自身的替换（非本插件改动），未计入列表。',
  'path.title': '现在的路',
  'path.header': '{title}（{messages} 条消息 / {rounds} 轮）',
  'path.headerLoading': '{title}（对话尚未加载，消息数/轮次暂不可用）',
  // R31: start text / summary (if any) — when the summary is missing, show the original text as it is.
  'path.start': '起点',
  // Page-top order hint + the row-end "clickable" hint.
  'timeline.orderHint': '最近的改动在最下面',
  // The round at the row start (inferred from the log; if unavailable the whole prefix is omitted).
  'timeline.round': '第 {n} 轮',
  'timeline.openEntry': '查看这一档',
  // White-screen failures: panel-level error-boundary hints and retry.
  'view.errorTitle': '编辑管理渲染出错',
  // Every registered surface has its own title (shared by the hint/retry copy).
  'panel.error.marker': '编辑 / 删除 标记渲染出错',
  'panel.error.actions': '消息操作按钮渲染出错',
  'panel.error.userActions': '用户消息操作渲染出错',
  'panel.error.assistantEdit': '回复编辑视图渲染出错',
  'panel.error.reference': '原问法对照行渲染出错',
  'panel.error.options': '设置项渲染出错',
  'view.errorHint': '这个面板暂时无法显示（宿主其他部分不受影响）。可以点「重试」重新渲染。',
  'view.errorRetry': '重试',
  'tree.view': '树图',
  'tree.list': '列表',
  'tree.viewToggle': '结构视图切换',
  'tree.fit': '适配视图',
  'tree.reset': '重置视图',
  'tree.hint': '拖拽平移 · 滚轮缩放',
  'tree.empty': '暂无可展示的节点',
  'tree.errorTitle': '版本树渲染出错',
  'tree.detailTitle': '节点详情',
  'tree.close': '关闭',
  'tree.fullText': '加载全文',
  'path.round': '第 {n} 轮',
  'path.empty': '（当前没有对话轮次）',
}
/** English dictionary, checked complete against the zh key set. */
export const en = {
  // “Edit” opens the inline editor at this message (nothing is submitted yet); the
  //   confirm action still restarts from this message (zh/en stay paired).
  'action.edit': 'Edit',
  'action.editAria': 'Edit this message',
  // Destructive: the chip only opens this confirmation; the request is sent on confirm.
  // Say “delete” and nothing else.
  // The content really is still there, so keep the one genuinely working way back.
  // Pause the in-flight turn before deleting. The
  // failure/timeout copies are user-visible on purpose: never silent.
  'action.recallPausing': 'Pausing the current run…',
  'action.recallPauseFailed': 'Could not pause the current run; the delete continued',
  'action.recallPauseTimeout': 'Timed out waiting for the run to pause; the delete continued',
  'action.regenerate': 'Regenerate',
  'action.send': 'Send',
  'action.sendOnlyThis': 'Change this text only (keep what follows)',
  'action.sendOnlyThisHint': 'Replace only this message and its reply; the conversation after it stays as is (no new timeline branch).',
  'action.sendFromHere': 'Resend (restart from here)',
  'action.sendFromHereHint': 'Resending restarts from here: this message and everything after it will be replaced/hidden and continue on a new timeline branch. Large ranges are refused by the guard — then the error offers “Change this text only (keep what follows)”.',
  // Edit-and-resend sends text only: the original message's images were put back in the composer; send again to include them.
  'action.reopenBlocked': 'This message and everything after it is too large a range to restart (refused by the guard). If you only meant to change this text, use the fallback:',
  'error.rollbackGuide': 'This rewrite spans too much (large sessions cannot be rewritten in place): this message and everything after it cannot be replaced together. Use “Change this text only (keep what follows)” below, or start a new session to restart.',
  'action.cancel': 'Cancel',
  'action.delete': 'Delete message',
  'action.deleteAria': 'Delete this message',
  'action.editReply': 'Edit reply',
  'action.editReplyAria': 'Edit this reply',
  'delete.title': 'Delete message',
  'delete.body': 'This message leaves the model context and the visible conversation. The delete leaves a checkpoint in Manage Edits — you can put the messages back later with "Undo delete".',
  'delete.onlyThis': 'Only this message',
  'delete.fromHere': 'Delete history from here',
  'delete.fromHereHint': 'Removes everything after this message too — also undoable from Manage Edits.',
  'delete.failed': 'Delete failed. Please try again.',
  'edit.largeTitle': 'Restart from here?',
  'edit.largeBody': 'This edit removes {n} messages from the conversation.',
  'edit.largeHint': 'The replaced content leaves a checkpoint in Manage Edits — restore it later with "Undo delete".',
  'edit.largeConfirm': 'Restart from here',
  'edit.largeFailed': 'Edit failed. Please try again.',
  'edit.capacityTitle': 'This history does not fit the model window',
  'edit.capacityBody': 'This edit leaves about {tokens} tokens of earlier history, but the current model window is {window} tokens. The next request will most likely be rejected upstream (400).',
  'edit.capacityHint': 'Deleting earlier messages (or editing an earlier message) can bring the request back inside the window; you can also force it through.',
  'edit.capacityConfirm': 'Continue anyway',
  'edit.capacityFailed': 'The upstream rejected the request; history was not changed.',
  'replyEdit.title': 'Edit reply',
  'replyEdit.body': 'Tick the elements to keep and untick the ones to remove. Tool calls can only be removed, never kept. Saving rewrites the turn for real: the old reply and every step of it leave the model context.',
  'replyEdit.empty': 'Keep at least one element.',
  'replyEdit.text': 'Text',
  'replyEdit.reasoning': 'Reasoning',
  'replyEdit.toolCall': 'Tool call',
  'replyEdit.image': 'Image',
  'replyEdit.other': 'Other block',
  'replyEdit.keepHint': 'Untick to remove',
  'replyEdit.selectAll': 'Select all',
  'replyEdit.unselectAll': 'Unselect all',
  'replyEdit.save': 'Save',
  'replyEdit.failed': 'Save failed. Please try again.',
  'ring.prev': 'Previous branch',
  'ring.next': 'Next branch',
  'ring.label': 'Branch {current} of {total}',
  // Branch view (version ring switches the conversation view, read-only):
  'branch.readonly': 'Read-only view: you are viewing an earlier branch. Editing and sending are disabled.',
  'branch.backToLatest': 'Back to latest',
  // op='edit' notice copy: same “Resend” wording as the button (zh/en paired).
  'marker.edit': 'Resent (this message and everything after it restarted); the conversation continues from the new message',
  'marker.regenerate': 'Reply regenerated',
  // Rollback marker (op 'restore'): the surface rewound to that checkpoint.
  'marker.restore': 'Rolled back to this checkpoint',
  'marker.originalLabel': 'Original input',
  'marker.referenceHint': 'Click to expand the original input (reference only, never sent to the model)',
  'marker.degradedHint': 'This operation spans a large part of the conversation; content stays visible to protect your history (the log is intact).',
  // the old copy pointed at the removed "Hide shadowed messages"
  //   switch (dropped in 0.4.120) — a dead end. The real way out is the per-marker
  //   "Restore display" button.
  // Cancel marker (0.4.124) — notice copy, button, status.
  'marker.unhideAction': 'Restore display',
  'marker.unhiding': 'Restoring…',
  'marker.unhideHint': 'Show the content this marker hides again (display only: the log is append-only and the model context is unchanged)',
  'marker.restored': 'Display restored',
  // True restore (0.4.126) — log-level undo: puts the deleteed content back on the
  // MODEL surface so edit/resend/delete work again (vs. "Restore display", which is UI-only).
  'marker.trueRestoring': 'Restoring for real…',
  'marker.trueRestoreReload': 'The log was rewritten: a re-read signal was pushed, this session view reloads right away and the restored content is visible again (the model surface is restored). If the view still shows the old one, reload the page (or reopen the session).',
  'error.unshadowHeld': 'The session file is held by another process: close the process holding it and retry.',
  'error.unshadowRunning': 'This session has an in-flight turn: stop the current reply (stop button / wait for it to settle), then retry.',
  'error.unshadowReshadowed': 'That range is shadowed again by a later marker: true-restore the later marker first, then this one.',
  'error.unshadowUnavailable': 'This host did not wire the true-restore capability (the host must inject the log-surgery surface).',
  'error.unshadowLsof': 'Cannot verify whether the session file is in use (lsof unavailable): refusing to proceed.',
  'marker.t1Broken': 'Edit applied; this marker will break /compact for this session. Offline clean-up: close the session and run dsh-log-contract fix --drop-turnnull (the edit reverts to the original content).',
  'options.stopOnEdit': 'Stop ongoing chat after submitting an edit',
  'options.stopOnEditDesc': 'When on, submitting an edit stops the in-flight reply before resending; when off, the edit is submitted without waiting for the stop.',
  'options.showOriginalInput': 'Show the original input after editing',
  'options.versioning': 'Edit history & artifact snapshots',
  'options.versioningDesc': 'On: every delete/edit saves a checkpoint (messages and touched files) powering the Manage Edits list and artifact rollback. Off: only rewinds context — no checkpoints, no artifact tracking (lightest).',
  'options.git': 'Git integration',
  'options.gitDesc': 'On: uses git to record and roll back when the workspace is a repository (never auto-commits, never touches your branches); non-repo workspaces can enable git from the timeline. Off: built-in snapshots under the plugin data home only — the plugin never touches the workspace git state; equivalent features.',
  'timeline.open': 'Timeline',
  'timeline.openAria': 'Open the session timeline',
  'timeline.title': 'Manage Edits',
  'timeline.intro': 'Every delete / edit / regenerate saves what it replaced. {total} changes in total ({shown} shown) — click one to expand.',
  'view.simpleChatEdit': 'Manage Edits',
  'timeline.refresh': 'Refresh',
  'badge.hint': 'A stable lineage ID derived from the session id (titles change, badges never do).',
  'timeline.close': 'Close',
  'timeline.empty': 'No edits recorded yet. A delete / edit / regenerate saves one here.',
  'timeline.loading': 'Loading…',
  'timeline.error': 'Failed to load the timeline',
  'timeline.kind.recall': 'Delete',
  'timeline.kind.delete': 'Delete',
  'timeline.kind.edit': 'Resend',
  'timeline.kind.regenerate': 'Regenerate',
  'timeline.kind.restore': 'Restore',
  'timeline.kind.compaction': 'Compaction',
  'timeline.kind.replace': 'Replace',
  'timeline.messages': '{count} messages at this point',
  'timeline.files': 'artifacts: {created} created / {modified} modified / {deleted} deleted',
  'timeline.filesNone': 'no artifact changes',
  'timeline.why.recall': 'Everything after this point is dropped; the conversation continues from here.',
  'timeline.why.edit': 'This message was rewritten and resent; the original wording is kept for comparison.',
  'timeline.why.regenerate': 'This reply was regenerated; the previous reply leaves the conversation.',
  'timeline.why.restore': 'The conversation returns to its state at this checkpoint.',
  'timeline.why.compaction': 'Earlier context was compacted at this point.',
  'timeline.why.replace': 'A replacement happened here; the old content leaves the conversation.',
  'timeline.why.delete': 'These messages were removed from the conversation; the delete can be undone from this read-point.',
  // Undo delete (unshadow re-add): row chip + confirm dialog copy.
  'revert.chip': 'Undo delete',
  'revert.chipHint': 'Put back what this delete removed (only allowed while the session is idle).',
  'revert.title': 'Undo delete',
  'revert.desc': 'Puts the {count} removed message(s) back into the conversation.',
  'revert.idleNote': 'Only allowed while the session is idle (nothing generating, nothing queued).',
  'revert.reloadNotice': 'The delete marker stops hiding rows immediately; the message content returns after you re-open this session (or refresh the page) — the host has no live reload.',
  'revert.confirm': 'Undo delete',
  'revert.done': 'Put {count} message(s) back. Re-open this session to see them.',
  'revert.already': 'This delete was already undone; nothing was written again.',
  'revert.failed': 'Undo failed; please try again.',
  'revert.doneClose': 'Close',
  'what.fullTruncated': 'very long content — the excess is elided.',
  'timeline.preview': 'Rollback preview',
  'timeline.restoreTo': 'Back to this checkpoint',
  'timeline.previewDesc': 'Returns to the checkpoint taken at "{kind}" ({version}).',
  'timeline.contextOnly': 'Context only',
  'timeline.contextOnlyDesc': 'Remove messages after this checkpoint (the log audit trail stays)',
  'timeline.artifactsOnly': 'Artifacts only',
  'timeline.artifactsOnlyDesc': 'Restore the files this checkpoint touched to their state back then',
  'timeline.both': 'Both',
  'timeline.bothDesc': 'Roll back the context first, then the artifacts',
  'timeline.messagesRemoved': '{count} messages will be removed',
  'timeline.noChanges': 'Already at this checkpoint; nothing to change',
  'timeline.artifactsList': 'Files to change ({count})',
  'timeline.artifactsImpact': 'Will change or delete {count} files (listed below)',
  'timeline.artifact.restore': 'restore',
  'timeline.artifact.delete': 'delete',
  'timeline.artifact.skip': 'skip',
  'timeline.confirm': 'Confirm rollback',
  'timeline.cancel': 'Cancel',
  // Unified restore list (readpoints + checkpoint preimages)
  'timeline.kind.preimage': 'Pre-operation snapshot',
  'restore.orderHint': 'Newest changes are at the top',
  'restore.loadMore': 'Load more',
  // P2-a restore skeleton/search/multi-select export.
  'restore.groupTurn': 'Round {turn} · {count} changes',
  'restore.searchPlaceholder': 'Search round or keyword',
  'restore.kindAll': 'All',
  'restore.selectAll': 'Select all',
  'restore.exportSelected': 'Export {count}',
  // Manage Edits audit (replaces the deleted retrace CLI): stats / command
  // search / raw tool-output export.
  'audit.open': 'Audit',
  'audit.title': 'Tool-call audit',
  'audit.close': 'Close',
  'audit.loading': 'Loading audit…',
  'audit.failed': 'Audit failed: {message}',
  'audit.stats.calls': 'Calls',
  'audit.stats.results': 'Results',
  'audit.stats.paired': 'Paired',
  'audit.stats.orphans': 'Orphans',
  'audit.stats.pairingRate': 'Pairing rate',
  'audit.stats.outputBytes': 'Output bytes',
  'audit.stats.commands': 'Commands',
  'audit.topTitle': 'Top commands (15)',
  'audit.commandNone': '(no command)',
  'audit.searchTitle': 'Search by command',
  'audit.searchPlaceholder': 'Command regex, e.g. git|npm',
  'audit.search': 'Search',
  'audit.searching': 'Searching…',
  'audit.searchEmpty': 'No matching calls',
  'audit.searchTotal': '{matched} of {total} calls',
  'audit.expand': 'Show output',
  'audit.collapse': 'Hide output',
  'audit.noOutput': 'no paired output',
  'audit.exportTitle': 'Export tool outputs',
  'audit.minSize': 'Min output bytes',
  'audit.export': 'Export zip',
  'audit.exporting': 'Exporting…',
  'audit.exported': 'Exported {count} outputs ({bytes} bytes)',
  'audit.exportTruncated': ' ({count} truncated)',
  'audit.exportEmpty': 'Nothing to export',
  // File versions / diff (replaces CLI file-history / file-diff).
  'files.open': 'Files',
  'files.title': 'File versions',
  'files.close': 'Close',
  'files.empty': 'No file writes recorded in this session',
  'files.versions': '{count} versions',
  'files.versionRow': 'v{n} · {kind} · {size} chars',
  'files.base': 'Base',
  'files.compare': 'Compare',
  'files.versionColumn': 'Version',
  'files.sizeColumn': 'Size · time',
  'files.diffTitle': '{from} → {to}',
  'files.added': '+{count}',
  'files.removed': '−{count}',
  'files.same': 'identical',
  'files.selectTwo': 'Pick two versions to diff',
  'files.singleVersion': 'Only one version — nothing to diff',
  'files.loading': 'Loading file history…',
  'files.failed': 'File history failed: {message}',
  'files.diffFailed': 'Diff failed: {message}',
  'files.truncated': 'Diff truncated',
  'restore.emptyFiltered': 'No matching restore points',
  'restore.preimageLine': 'Pre-operation snapshot · {count} file(s)',
  'restore.fileMark': 'Restorable files',
  'restore.fileMarkHint': 'This entry carries file preimages; rolling back also restores files',
  'restore.rollback': 'Roll back…',
  'restore.jump': 'Back to conversation',
  'restore.export': 'Export as…',
  'restore.previewTitle': 'Rollback preview',
  'restore.previewDesc': 'Round {round} · {kind}',
  'restore.messages': 'The conversation rewinds to this round ({count} messages)',
  'restore.noContext': 'No conversation change',
  'restore.filesImpact': 'Touches {count} file(s)',
  'restore.noFiles': 'This entry has no file preimages — conversation only.',
  'restore.noFileSnapshot': 'No file snapshot for this entry (conversation only).',
  'restore.risk': 'Rolling back overwrites the current files — export a backup first if you need one.',
  'restore.hostTooOld': 'The host version is too old — upgrade and restart (list will not include checkpoint preimages; rollback stays limited to recorded readpoints).',
  'restore.pendingNotice': 'This checkpoint preimage is unfinished — only the conversation can be rolled back.',
  'restore.pendingHint': 'This entry\'s preimage record is unfinished (operation did not commit)',
  'restore.confirm': 'Roll back',
  'restore.busy': 'Rolling back…',
  'restore.outcomeTitle': 'Rollback result',
  'restore.done': 'Rollback complete',
  // Pre-operation checkpoint restore (Batch3 UI)
  'checkpoint.title': 'Manage Edits (pre-operation)',
  'checkpoint.empty': 'No checkpoints yet. Restoring saves the current state first.',
  'checkpoint.loadFailed': 'Failed to load checkpoints: {message}',
  'checkpoint.files': '{count} file(s)',
  'checkpoint.restore': 'Restore…',
  'checkpoint.conversationOnly': 'Restore conversation only…',
  'checkpoint.pending': 'unfinished operation',
  'checkpoint.filesUnavailable': 'file snapshot expired',
  'checkpoint.previewTitle': 'Restore checkpoint',
  'checkpoint.previewDesc': 'preimage {version}',
  'checkpoint.messages': 'The conversation rewinds to this checkpoint ({count} messages)',
  'checkpoint.noContext': 'No conversation change',
  'checkpoint.filesImpact': 'Touches {count} file(s)',
  'checkpoint.noFiles': 'No file changes',
  'checkpoint.action.restore': 'restore',
  'checkpoint.action.delete': 'delete (did not exist before)',
  'checkpoint.action.skip': 'skip',
  'checkpoint.cancel': 'Cancel',
  'checkpoint.confirm': 'Restore',
  'checkpoint.busy': 'Restoring…',
  'checkpoint.expired': 'Snapshot expired — preview again',
  'checkpoint.repreview': 'Preview again',
  'checkpoint.retry': 'Preview again and retry',
  'checkpoint.resultTitle': 'Restore result',
  'checkpoint.complete': 'Restore complete',
  'checkpoint.partial': 'Some files were not restored — retry available',
  'checkpoint.unsupported': 'Safe deletion is unavailable here; that file was left untouched',
  'checkpoint.status.restored': 'restored',
  'checkpoint.status.deleted': 'deleted',
  'checkpoint.status.skipped': 'skipped',
  'checkpoint.status.failed': 'failed',
  'checkpoint.status.unsupported': 'unsupported',
  'checkpoint.kind.restore': 'pre-operation snapshot',
  'checkpoint.kind.input': 'pre-input snapshot',
  'checkpoint.close': 'Close',
  'timeline.busy': 'Rolling back…',
  'timeline.detail': 'Details',
  'timeline.jump': 'Jump',
  'timeline.jumpFailed': 'This checkpoint lies too far back (beyond the auto-load budget) to locate directly. Scroll up to load earlier messages, or use Details to read its original event text.',
  'timeline.doctorWarn': 'This session has {count} edit/delete markers; clean them before compacting (/compact) or compaction may fail.',
  'timeline.gitRepo': 'git repository',
  'timeline.gitHead': 'HEAD {hash}',
  'timeline.gitDirty': 'working tree has uncommitted changes',
  'timeline.gitInit': 'Enable git checkpoints',
  'timeline.gitInitDesc': 'Runs git init in the workspace (adds a minimal .gitignore and a baseline commit); rollback will prefer git.',
  'timeline.gitInitConfirm': 'Initialize git in this workspace?',
  'error.generic': 'Operation failed; please try again',
  'error.busy': 'Stop the current reply before deleting or editing',
  // Rollback failures are never silent again (preview + confirm); the raw cause is kept.
  'error.rollbackPreview': 'Rollback preview failed: {message}',
  'error.rollback': 'Rollback failed: {message}',
  // localized by code (see zh). Never show the raw host copy verbatim.
  'error.targetShadowed': 'This message is inside a folded (read-only) history block: expand that block to edit it, or append a new message instead. You can also use Restore (unshadow, ⚠ rewrites a history copy) to bring the range back to the model surface, then delete/edit it.',
  'error.messagePending': 'Message is still being generated; edit it once it finishes',
  'error.messageNotFound': 'That message is not in the session log (deleted, or the id is invalid)',
  'error.spanReplayFailed': 'Could not compute the shadow range (internal error): session-log replay failed; retry or report this session',
  'what.summaryTag': 'Summary',
  'what.more': '{count} more',
  'what.compacted': 'the host compacted this context (not caused by this rewind) — originals are no longer in the log',
  'what.currentLabel': 'Continued',
  'what.oldVoid': 'discarded',
  'what.oldLabel': 'previously:',
  'what.role.unknown': 'Old content',
  'what.role2.user': "this round's input",
  'what.role2.assistant': "the assistant's reply",
  'what.role2.tool': 'tool output',
  'what.role2.unknown': 'original content',
  'what.nowLabel': 'now: ',
  'what.resentSame': 'resent unchanged; previously: ',
  'title.clean': 'Clean',
  'title.cleanHint': 'Remove the "[lineage ID]" prefix that older versions wrote into session titles. This already runs automatically when the plugin loads; use the button to re-run it (renames titles only — never touches session content)',
  'title.cleanConfirm': 'Remove old prefixes from session titles? This only renames titles and never modifies session content.',
  'title.cleaning': 'Cleaning…',
  'title.cleanDone': 'Scanned {scanned} sessions, cleaned {restored} titles, skipped {skipped} (no prefix)',
  'title.cleanFailedCount': ', {failed} failed',
  'title.cleanPending': '; {pending} session(s) are not loaded — open them and run this again',
  'title.cleanError': 'Clean-up failed: {message}',
  'what.recallRemoved': 'removed {count} message(s) — originals below',
  'what.noNewRecall': 'no new counterpart — later input follows this delete',
  'what.noNewMissing': 'the counterpart for this entry is no longer in the log',
  'what.role.user': 'Message you sent',
  'what.role.assistant': 'Reply generated by the assistant',
  'what.role.tool': 'Tool execution result',
  'what.discarded': 'this change discarded {count} messages',
  'what.countShort': 'replaced {count} messages',
  'row.expand': 'Details',
  'row.collapse': 'Collapse',
  'tree.moreLevels': '{count} more levels',
  'tree.changes': '{count} more changes in this entry',
  'tree.collapse': 'Collapse',
  'tree.deepen': 'Open one more level',
  'timeline.collapseHint': 'Collapse: {label}',
  'timeline.collapseHintTitle': 'Collapse this entry (no need to scroll to the bottom)',
  'quiet.note': ' (no output, no artifact changes)',
  'quiet.blockTitle': 'Simple changes ({count})',
  'quiet.merged': '{count} changes in a row',
  'quiet.expand': '▸ Show',
  'quiet.jumpLatest': 'Jump to the latest message',
  'host.replacements': '{count} host-side surface replacements (not changes made by this plugin) are excluded from the list.',
  'path.title': 'Current path',
  'path.header': '{title} ({messages} messages / {rounds} rounds)',
  'path.headerLoading': '{title} (conversation not loaded — message/round counts unavailable)',
  'path.start': 'Start',
  'timeline.orderHint': 'newest changes are at the bottom',
  'timeline.round': 'Round {n}',
  'timeline.openEntry': 'Open this entry',
  'view.errorTitle': 'Edit history failed to render',
  'panel.error.marker': 'Edit / delete marker failed to render',
  'panel.error.actions': 'Message action strip failed to render',
  'panel.error.userActions': 'User message actions failed to render',
  'panel.error.assistantEdit': 'Reply editor failed to render',
  'panel.error.reference': 'Original-input comparison failed to render',
  'panel.error.options': 'Settings row failed to render',
  'view.errorHint': 'This panel could not render (the rest of the app is unaffected). Use Retry to render it again.',
  'view.errorRetry': 'Retry',
  'tree.view': 'Tree',
  'tree.list': 'List',
  'tree.viewToggle': 'Switch structure view',
  'tree.fit': 'Fit view',
  'tree.reset': 'Reset view',
  'tree.hint': 'Drag to pan · wheel to zoom',
  'tree.empty': 'No nodes to display',
  'tree.errorTitle': 'Version tree failed to render',
  'tree.detailTitle': 'Node details',
  'tree.close': 'Close',
  'tree.fullText': 'Load full text',
  'path.round': 'Round {n}',
  'path.empty': '(no conversation rounds yet)',
}

// ---------------------------------------------------------------------------
// Operation-failure copy
// ---------------------------------------------------------------------------
/**
 * Operation-failure copy: code → localized mapping (t picks zh/en by the current locale); host
 * errors are no longer passed through verbatim. The target-shadowed/message-pending host copies
 * were already switched to Chinese on the host side and share the dictionary's source — here they
 * still go through t() by code, so the English UI also shows English; unmapped codes pass the host
 * message through (if the host is already Chinese, use it directly; e.g. Chinese errors from fold
 * other than target-shadowed), falling back to error.generic when there is no message. The host
 * also attaches messageId/seq on the error (troubleshooting suggestion 3).
 */
export function opFailureText(code, message, t) {
  if (code === 'agent-busy') return t('error.busy')
  if (code === 'target-shadowed') return t('error.targetShadowed')
  if (code === 'message-pending') return t('error.messagePending')
  // New error codes for explicit states (missing them would show English users the host's Chinese copy)
  if (code === 'message-not-found') return t('error.messageNotFound')
  if (code === 'span-replay-failed') return t('error.spanReplayFailed')
  if (code === 'rollback-guide') return t('error.rollbackGuide')   // no longer asks users to do the unimplemented "create branch"
  // Refusal reasons for true restore (0.4.126): must say "what to do next", not just dump the host's long
  //   sentence (the English UI needs English copy too).
  if (code === 'session-held') return t('error.unshadowHeld')
  if (code === 'session-running') return t('error.unshadowRunning')
  if (code === 'restore-re-shadowed') return t('error.unshadowReshadowed')
  if (code === 'unshadow-unavailable') return t('error.unshadowUnavailable')
  if (code === 'lsof-unavailable') return t('error.unshadowLsof')
  // Contract violations are **internal errors**; the detail (contract name/expected/actual) only goes to the log — users don't see technical details
  if (code === 'contract-violation') return t('error.generic')
  return message ?? t('error.generic')
}

/**
 * The **single source of truth** for deciding when "restart from here" is blocked (⇒ the fallback
 * action "Change this text only (keep what follows)" is revealed).
 *
 * Editing's main semantics is always restart (`fromScratch: true`); the fallback `fromScratch: false`
 * only appears when the restart **itself** fails and the failure reason is "this restart cannot be
 * done" — shown in a different row from the main button, never side by side with it. Based on the
 * host's **actual error shapes** (the op envelope in `lib/host-core.js` only passes through
 * `code`/`message`; `needsConfirm`/`shadowed`/`share` never reach the client, so the decision can
 * only be made by code):
 *  - `rollback-guide` — the extreme-rollback gate (`lib/prewrite-guard.js`, shadowed node count/share
 *    over the extreme line). This is exactly the code behind the `error.rollbackGuide` copy and the
 *    only authoritative "range too large" signal.
 *  - `marker-rejected` — write-path/contract rejection (the W series in `lib/prewrite-guard.js`). When
 *    the tail span used for the restart is rejected, the round span that changes only this message is
 *    a **different, smaller span** — an alternative action still exists.
 *  - `span-replay-failed` — the file-side tail span cannot be replayed (`replay-failed` in
 *    `lib/host-core.js`). The round span is computed by an independent probe (`lib/index.js` picks
 *    `tail`/`round` by `fromScratch`), so "restart span cannot be computed" ≠ "this-message-only span
 *    cannot be computed".
 *
 * Explicitly **not** included: `target-shadowed`/`message-not-found`/`message-pending` (problems with
 * the target itself — the round span fails too; offering the fallback button would only make the user
 * hit the wall again), `agent-busy` (a retryable transient state), `not-user-message`/`blank-text`/
 * `agent-unavailable` (span-independent). In those cases retrying the main button or picking another
 * target is the alternative action, so the fallback entry does not appear.
 */
export function isReopenBlocked(code) {
  return code === 'rollback-guide' || code === 'marker-rejected' || code === 'span-replay-failed'
}

/**
 * Rollback-failure copy (shared by preview + confirm): i18n prefix + **raw error** (for diagnosis).
 * `cause` may be an Error from a rejected promise ('HTTP 500') or an ok:false host message string;
 * both are kept. Falls back to error.generic when nothing usable is available.
 */
export function rollbackFailureText(key, cause, t) {
  const raw = cause instanceof Error ? cause.message : (typeof cause === 'string' ? cause : '')
  return t(key, { message: raw || t('error.generic') })
}
