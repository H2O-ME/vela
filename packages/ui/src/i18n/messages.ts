/**
 * 界面文案（简体中文）。
 *
 * key 直接采用 ZCode `packages/ui/src/i18n/locales/zh-CN.ts` 的 message id，
 * 值逐条取自同一文件；这样后续补 en-US 或其他语言时，组件不需要改调用点。
 *
 * Vela 独有、ZCode 没有对应 key 的文案集中在文件末尾的 `vela.*` 分组，
 * 命名同样遵循 `模块.语义` 的格式。
 */

import { conversationMessages } from "./messagesConversation.js";
import { subagentsMessages } from "./messagesSubagents.js";
import { commandCenterMessages } from "./messagesCommandCenter.js";

const coreMessages = {
  // ---- common ----
  "common.loading": "加载中...",
  "common.close": "关闭",
  "common.cancel": "取消",
  "common.confirm": "确认",
  "common.edit": "编辑",
  "common.save": "保存",
  "common.saving": "保存中…",
  "common.delete": "删除",
  "common.refresh": "刷新",
  "common.more": "更多",
  // 顶栏「…」菜单（文案照 ZCode appHeader.*）。
  "appHeader.copyTaskPath": "复制任务路径",
  "appHeader.copySessionId": "复制会话 ID",

  // ---- task list / sidebar ----
  "taskList.title": "任务列表",
  "taskList.newThread": "新建任务",
  "taskList.untitled": "新任务",
  "taskList.noTasks": "暂无任务",
  "taskList.justNow": "刚刚",
  "taskList.minutesAgo": "{minutes}分",
  "taskList.hoursAgo": "{hours}小时",
  "taskList.daysAgo": "{days}天",
  "taskList.rename": "重命名任务",
  "taskList.renamePlaceholder": "任务名称",
  "taskList.archive": "归档任务",
  "taskList.archiveBlockedWhileRunning": "任务运行中，请先停止后再归档",
  "taskTimeline.today": "今天",
  "taskTimeline.yesterday": "昨天",
  "taskTimeline.daysAgo": "{days} 天前",
  "taskTimeline.thisWeek": "本周",
  "taskTimeline.lastWeek": "上周",
  "taskTimeline.thisMonth": "本月",
  "taskTimeline.lastMonth": "上月",
  "taskTimeline.older": "更早",
  "project.projects": "项目",
  "project.tasks": "任务",
  "project.view": "筛选视图",
  "project.viewByProject": "按项目",
  "project.viewRecentlyUpdated": "最近更新",
  "project.viewUnread": "按未读",
  "project.hasUnread": "项目有未读任务",
  "project.expandAll": "全部展开",
  "project.collapseAll": "全部折叠",
  "taskList.noUnreadTasks": "暂无未读任务",
  "taskList.markAsUnread": "标记为未读",
  // 文件树 Git 状态（文案照 ZCode git.kind.* / git.section.untracked）。
  "git.kind.modified": "修改",
  "git.kind.added": "新增",
  "git.kind.deleted": "删除",
  "git.kind.renamed": "重命名",
  "git.section.untracked": "未跟踪",
  "workspaceFileTree.gitStatus.ignored": "已忽略",
  // 计划胶囊（文案照 ZCode chat.capsule.todo.*）。
  "chat.capsule.todo.running": "处理中",
  "chat.capsule.todo.completed": "已完成",
  "chat.capsule.todo.pending": "待处理",
  // 活动胶囊（文案照 ZCode chat.capsule.activity.*）：子智能体运行态汇总。
  "chat.capsule.activity.running": "活跃中",
  "chat.capsule.activity.completed": "已完成",
  "chat.capsule.activity.stopped": "已停止",
  "chat.capsule.activity.failed": "失败",
  // 活动面板的「停止」按钮（ZCode chat.statusPanel.runningStop）。
  "chat.statusPanel.runningStop": "停止",
  "workspaceFileTree.showChangedFiles": "仅显示变更文件",
  "workspaceFileTree.showAllFiles": "显示全部文件",
  "workspaceFileTree.searchLabel": "搜索文件",
  "workspaceFileTree.searchPlaceholder": "搜索文件...",
  "workspaceFileTree.clearSearch": "清空文件搜索",
  "workspaceFileTree.searchEmpty": "没有匹配的文件",
  "vela.fileTree.noChangedFiles": "没有变更文件",
  "project.pin": "置顶",
  "project.unpin": "取消置顶",
  "project.name": "项目名称",
  "workspaceSidebar.addProject": "添加项目",
  "settings.title": "设置",

  // ---- draft / composer ----
  "chat.empty.greeting.morningEarly": "早上好呀，新的一天开始啦",
  "chat.empty.greeting.morning": "上午好呀，有什么想让我帮忙的吗",
  "chat.empty.greeting.noon": "中午好呀，要不要先休息一下",
  "chat.empty.greeting.afternoon": "下午好呀，接下来交给我吧",
  "chat.empty.greeting.evening": "晚上好呀，今天辛苦啦",
  "chat.empty.greeting.lateNight": "夜深啦，别忘了照顾好自己哦",
  "chat.placeholder.newTask":
    "向 Vela 提问，使用 @ 添加上下文，使用 / 选择命令或能力",
  "chat.placeholder.noSession": "请先添加项目，再开始输入",
  "chat.input.enterToSend": "Enter 发送 · Shift+Enter 换行",
  "chat.input.awaitingApproval": "等待你的确认",
  "chat.send": "发送",
  "chat.stop": "停止",
  "chat.scrollToBottom": "滚动到底部",
  // 会话错误横幅（文案照 ZCode zh-CN 的 chat.error.*）。
  "chat.error.expandDetails": "展开详情",
  "chat.error.copyFull": "复制",
  "chat.error.copyFull.copied": "已复制完整报错信息",
  "chat.error.dismiss": "关闭错误提示",
  // 错误边界（文案照 ZCode zh-CN 的 appError.*）。
  "appError.sectionTitle": "这块界面出了点问题",
  "appError.sectionDescription":
    "错误已经限制在当前区域，其它功能可以继续使用。你可以先重试这个区域；如果问题持续，再刷新应用。",
  "appError.sectionRetry": "重试此区域",
  "appError.reload": "刷新应用",
  "appError.details": "查看组件堆栈",
  "appError.unknown": "未知错误",
  "appError.title": "应用界面出了点问题",
  "appError.description":
    "刚才的页面错误已经被拦住了，所以不会直接白屏。你可以先重试；如果问题持续，再刷新应用恢复界面。",
  "appError.retry": "重试",
  // 队列文案逐条取自 ZCode zh-CN（chat.queue.*）。
  "chat.queue.enqueue": "加入队列",
  "chat.queue.title": "待发送消息（{count}）",
  "chat.queue.sendNow": "立即",
  "chat.queue.promoting": "等待切换",
  "chat.queue.remove": "移除待发送消息",
  // 编辑 / 重排照 ZCode `ConversationQueuePanel` 的动作语义；编辑锁（多窗口）未实现，
  // 编辑态是 Vela 单窗口简化：文本进 composer，发送 = 原地替换（editQueueItem）。
  "chat.queue.edit": "编辑",
  "chat.queue.editing": "正在编辑待发送消息，发送将替换原文",
  "chat.queue.editCancel": "取消编辑",
  "chat.queue.editSubmit": "替换队列消息",
  "chat.queue.moveUp": "上移",
  "chat.queue.moveDown": "下移",
  // 文案照 ZCode `followupModeSettings` 的修饰键反转提示。
  "chat.followup.sendNow": "立即发送",
  "chat.queue.enqueue.description":
    "把当前草稿加入发送队列，等这一轮回复结束后自动继续。",
  "chat.queue.paused.stopped": "由于你中断了当前响应，队列已暂停",
  "chat.queue.paused.manual": "队列已暂停",
  "chat.queue.paused.restarted": "已恢复上次排队的消息，点击继续后按顺序发送",
  "chat.queue.paused.error": "由于当前响应出错，队列已暂停（内容未丢失）",
  "chat.queue.resume": "继续",
  "chat.queue.resume.description": "继续按顺序自动发送队列中的内容",
  // ZCode 工具栏 / 权限模式文案（`chat-input-toolbar/display-help.ts` 与 zh-CN 逐条对齐）。
  "chat.toolbar.model.label": "选择模型",
  "chat.toolbar.model.search": "搜索模型",
  // ZCode 的搜索空态与「没有可用模型」分开：搜索无命中和确实没有模型
  // 是两种状态，复用一条文案会误导用户去配置而不是改搜索词。
  "chat.toolbar.model.empty": "未找到匹配模型",
  "common.clear": "清除",
  "chat.toolbar.mode.label": "切换模式",
  "chat.toolbar.combined.models": "模型",
  "mode.label.glm.build": "变更前确认",
  "mode.description.glm.build": "改文件前先问我。",
  "mode.label.glm.guarded": "自主模式",
  "mode.description.glm.guarded": "在有风险时询问",
  "mode.label.glm.yolo": "完全访问",
  "mode.description.glm.yolo": "减少确认次数。",
  "vela.composer.noModels": "没有可用模型",
  "vela.composer.noApiKey": "未配置密钥",

  // ---- workspace header / terminal ----
  "terminal.title": "终端",
  // 照 ZCode zh-CN.ts terminal 键位补齐（title / close / new / closeTab）。
  "terminal.close": "关闭终端面板",
  "terminal.new": "新建终端",
  "terminal.closeTab": "关闭 {title}",
  "vela.terminal.exited": "[进程已退出{code}]",
  "vela.terminal.startFailed": "[终端启动失败：{message}]",
  // Host 只接受一次 attach（已知限制），断线后无法自动重连，只能提示重启。
  "vela.hostDisconnected": "无法连接 Vela 后台进程，请重启应用。",
  "vela.window.minimize": "最小化窗口",
  "vela.window.maximize": "最大化或还原窗口",
  "vela.window.restore": "最大化或还原窗口",
  "vela.window.close": "关闭窗口",
  "vela.sidebar.collapse": "收起侧边栏",
  "vela.sidebar.expand": "展开侧边栏",
  "vela.sidebar.projectActions": "项目操作",
  "vela.sidebar.renameProject": "重命名项目",
  "vela.sidebar.removeProject": "从侧栏移除",
  "vela.sidebar.removeProjectTitle": "从侧栏移除项目“{name}”？",
  "vela.sidebar.removeProjectDescription":
    "项目下的任务会从侧栏隐藏；磁盘文件和会话记录不会被删除，但当前版本无法从界面恢复这些任务。",
  "vela.sidebar.deleteTask": "删除任务",
  "vela.sidebar.deleteTaskTitle": "删除任务“{name}”？",
  "vela.sidebar.deleteTaskDescription":
    "任务与会话记录将被永久删除，无法恢复。",
  "vela.sidebar.searchTitle": "搜索任务",
  "vela.sidebar.searchPlaceholder": "搜索任务...",
  "vela.sidebar.searchEmpty": "未找到任务",
  "workspace.closeTerminal": "关闭终端",
  "workspace.openSidePane": "打开侧边面板",
  "workspace.closeSidePane": "收起侧边面板",
  "workspace.disconnected": "连接已断开",
  "workspace.untitled": "新任务",
  "vela.noProjectSelected": "未选择项目",
  "vela.addProjectHint": "从左侧添加一个本地文件夹开始。",
  "vela.emptyProjects": "添加一个本地项目文件夹以开始任务。",
  "vela.openFolder": "打开文件夹",
  "vela.selectProject": "选择项目",
  "vela.providerNoModels": "所选 Provider 还没有配置模型。",
  "vela.providerNoApiKey":
    "还没有配置 API Key，请先在设置中完成配置再发送消息。",
  "vela.newTaskRequiresProject": "请先添加项目，再新建任务",
  "vela.session.loadFailed": "无法加载任务",
  "vela.session.loadFailedHint":
    "任务内容没有成功同步。可以重试加载；如果仍然失败，请重启 Vela。",
  "vela.session.retry": "重试",
  "vela.error.sessionBusy": "当前任务正在执行，请等本轮结束后再发送。",
  "vela.error.sessionNotFound": "任务不存在或已被删除。",
  "vela.error.modelNotConfigured":
    "当前任务还没有配置模型，请先在设置中选择模型。",
  "vela.error.subscribeTimeout": "会话加载超时，请重试。",
  "vela.error.projectNotFound": "项目不存在或已被移除。",
  "vela.error.providerNotFound": "当前供应商已停用或移除。请在输入框的模型菜单中切换模型，或在设置中启用供应商。",
  "vela.error.modelUnavailable": "当前模型已停用或移除。请在输入框的模型菜单中选择可用模型，再发送消息。",
  "vela.error.providerPersistFailed": "供应商配置保存失败，请重试。",
  "vela.error.permissionNotFound": "这条授权请求已失效，请等待任务继续。",

  // ---- file manager / file tree / preview ----
  "fileManager.title": "文件",
  "fileManager.empty": "从目录中选择一个文件",
  "fileManager.showNavigation": "显示文件导航",
  "fileManager.hideNavigation": "收起文件导航",
  "fileManager.closePreview": "关闭预览",
  "vela.sidePanel": "侧边面板",
  // 侧边面板多标签页（文案照 ZCode sidePane.* / terminal.title）。
  "sidePane.newTab": "新标签页",
  "sidePane.addTab": "新建标签页",
  "sidePane.openTab": "打开标签页",
  "sidePane.closeTab": "关闭「{title}」",
  "sidePane.closeCurrentTab": "关闭标签页",
  "sidePane.closeOtherTabs": "关闭其他标签页",
  "sidePane.closeAllTabs": "关闭全部标签页",
  // 子会话 tab 的通用标题（照 ZCode sidePane.subagent）。
  "sidePane.subagent": "子智能体",
  "sidePane.launcher.files": "从目录中选择一个文件",
  "sidePane.launcher.terminal": "运行命令和查看输出",
  "common.open": "打开",
  "vela.preview.tooLargeDescription": "{size} — 预览上限 {limit}。",
  "codeViewer.loadingFile": "正在读取文件...",
  "codeViewer.fileMissing": "文件不存在，或当前环境无法访问该路径。",
  "codeViewer.binary": "当前文件看起来像二进制内容，暂不支持代码预览。",
  "codeViewer.fileTooLarge": "文件过大，暂不支持预览。",
  "codeViewer.loadFailed": "无法读取此文件",
  "codeViewer.loadingImage": "正在加载图片预览...",
  "codeViewer.loadingMedia": "正在加载媒体预览...",
  "codeViewer.mediaUnsupported": "当前环境不支持播放这种媒体格式。",
  "codeViewer.mediaLoadFailed": "媒体加载失败，请稍后重试或使用外部应用打开。",
  // 目录栏「…」菜单（ZCode `WorkspaceFileTree` 的 fileManagerLabel / appHeader.copyPath）。
  "fileManager.openInFileManager": "在文件管理器中打开",
  "fileManager.copyPath": "复制路径",
  "vela.fileTree.refresh": "刷新文件",
  "vela.fileTree.readError": "无法读取此文件夹",
  "vela.fileTree.loading": "正在加载文件...",
  "vela.fileTree.empty": "此文件夹为空",
  "vela.fileTree.loadingRow": "加载中",

  // ---- permission ----
  "chat.permission.title": "需要权限",
  "chat.permission.subagentOrigin": "来自子代理",
  // 审批卡来源徽标（照 ZCode `chat.interactionOrigin.*`，zh-CN 逐字）。
  "chat.interactionOrigin.subagent": "子智能体",
  "chat.interactionOrigin.subagent.title": "来自子智能体：{agentType}",
  "chat.interactionOrigin.subagent.named": "子智能体 · {description}",
  "chat.interactionOrigin.subagent.titleNamed": "来自子智能体：{agentType} · {description}",
  "chat.permission.fallbackSummary": "该工具可能修改工作区或执行命令。",
  "chat.permission.deny": "拒绝",
  "chat.permission.allowForSession": "允许本会话",
  "chat.permission.allowForSession.description": "本会话内不再询问",
  "chat.permission.approve": "允许",
  "chat.permission.keyboardHint": "使用上下键选择，回车确认",

  // ---- settings ----
  "vela.settings.description":
    "API Key 在写入磁盘前会加密；除发送给你配置的模型供应商外，不会离开本机。",
  "vela.settings.configuredCount": "已配置 {configured} / {total}",
  "vela.settings.refresh": "刷新",
  "vela.settings.configured": "已配置",
  "vela.settings.needsKey": "需要密钥",
  "vela.settings.configure": "配置",
  "vela.settings.displayName": "显示名称",
  "vela.settings.baseUrl": "Base URL",
  "vela.settings.apiKey": "API Key",
  "vela.settings.keepKeyHint": "留空保持当前密钥",
  "vela.settings.saving": "保存中…",

  // ---- settings page (ZCode `settings.*` / `workspace.*` 文案) ----
  "workspace.backToWorkspace": "返回工作区",
  "settings.navLabel": "主要项",
  "settings.search.title": "搜索设置",
  "settings.search.empty": "未找到相关设置",
  "settings.sidebar.group.basics": "基础设置",
  "settings.systemTitle": "常规",
  "settings.locale": "界面语言",
  "settings.appearanceTitle": "外观",
  "settings.modelProviderTitle": "模型设置",
  "settings.mcpTitle": "MCP",
  "settings.skillsTitle": "技能",
  "settings.subagentsTitle": "子智能体",
  "settings.archivesTitle": "归档管理",
  // ---- 技能设置（照 ZCode `settings.skills.*`，zh-CN 文案逐字）----
  "skillsSettings.description":
    "管理项目级与用户级技能。启用后可在聊天里通过 $skill-name 使用。",
  "skillsSettings.loading": "加载中...",
  "skillsSettings.refresh": "刷新",
  "skillsSettings.noWorkspace": "请先打开工作区以管理技能。",
  "skillsSettings.noDescription": "暂无描述",
  "skillsSettings.emptyTitle": "没有可用技能",
  "skillsSettings.emptyDescription":
    "在项目的 .zcode/skills 或 .agents/skills 下放置 SKILL.md 即可被发现。",
  "skillsSettings.userScopeDesktopOnly": "当前阶段用户级技能仅支持桌面端。",
  "skillsSettings.scope.personal": "个人",
  "skillsSettings.scope.plugin": "插件",
  "skillsSettings.scope.workspaceFallback": "项目",
  "skillsSettings.detail.scope": "范围",
  "skillsSettings.detail.status": "状态",
  "skillsSettings.detail.path": "文件路径",
  "skillsSettings.detail.version": "版本",
  "skillsSettings.detail.slug": "Slug",
  "skillsSettings.detail.enabled": "已启用",
  "skillsSettings.detail.disabled": "已停用",
  "skillsSettings.diagnostics.summary":
    "技能加载诊断：{errorCount} 个错误，{warningCount} 个警告",
  "skillsSettings.diagnostics.expand": "展开诊断",
  "skillsSettings.diagnostics.collapse": "收起诊断",
  "skillsSettings.diagnostics.code.skill_root_not_found": "技能根目录不存在",
  "skillsSettings.diagnostics.code.skill_scan_failed": "扫描技能目录失败",
  "skillsSettings.diagnostics.code.skill_read_failed": "读取 SKILL.md 失败",
  "skillsSettings.diagnostics.code.skill_missing_frontmatter":
    "缺少 YAML frontmatter",
  "skillsSettings.diagnostics.code.skill_invalid_frontmatter":
    "frontmatter 格式不合法",
  "skillsSettings.diagnostics.code.skill_missing_name":
    "frontmatter 缺少 name 字段",
  "skillsSettings.diagnostics.code.skill_invalid_name":
    "name 字段不符合命名规范 (小写字母/数字/连字符)",
  "skillsSettings.diagnostics.code.skill_missing_description":
    "frontmatter 缺少 description 字段",
  "skillsSettings.diagnostics.code.skill_description_too_long":
    "description 超过 1024 字符",
  "skillsSettings.diagnostics.code.skill_unknown_frontmatter":
    "存在未识别的 frontmatter 字段",
  "skillsSettings.diagnostics.code.skill_duplicate_name": "同名技能已被忽略",
  "skillsSettings.diagnostics.code.skill_too_large": "SKILL.md 体积过大已截断",
  "skillsSettings.diagnostics.code.skill_not_found": "技能未找到",
  // ---- MCP 设置（ZCode mcpsettings.*；Vela 首版用整表单 + JSON 编辑）----
  "mcpSettings.add": "添加服务器",
  "mcpSettings.empty": "还没有配置 MCP 服务器",
  "mcpSettings.emptyHint":
    "MCP 服务器为 Agent 提供额外工具；配置保存在 mcp.json。",
  "mcpSettings.edit": "编辑",
  "mcpSettings.delete": "删除",
  "mcpSettings.deleteConfirm": "删除 MCP 服务器「{name}」？",
  "mcpSettings.name": "名称",
  "mcpSettings.type": "传输方式",
  "mcpSettings.command": "命令",
  "mcpSettings.url": "地址",
  "mcpSettings.args": "参数（每行一个）",
  "mcpSettings.cwd": "工作目录",
  "mcpSettings.env": "环境变量（JSON 对象）",
  "mcpSettings.headers": "请求头（JSON 对象）",
  "mcpSettings.enabled": "启用",
  "mcpSettings.save": "保存并重连",
  "mcpSettings.saving": "正在保存并连接…",
  "mcpSettings.invalidJson": "环境变量 / 请求头必须是 JSON 对象",
  "mcpSettings.nameRequired": "请填写名称",
  "mcpSettings.commandRequired": "请填写命令",
  "mcpSettings.urlRequired": "请填写地址",
  "mcpSettings.urlInvalidProtocol": "MCP 地址必须以 http:// 或 https:// 开头",
  "mcpSettings.urlMalformed": "MCP 地址格式不正确",
  "mcpSettings.urlHasCredentials":
    "请不要把账号密码写进 MCP 地址，令牌请填在 headers 里",
  "mcpSettings.duplicateName": "已存在同名服务器",
  "mcpSettings.configError": "mcp.json 解析失败：{error}",
  "mcpSettings.status.connected": "已连接 · {count} 个工具",
  "mcpSettings.status.connecting": "连接中",
  "mcpSettings.status.disconnected": "未连接",
  "mcpSettings.status.failed": "连接失败",
  "mcpSettings.status.disabled": "已停用",
  // MCP 连接失败分类（照 ZCode settings.mcp.failure.* + failureAdvice.*）：
  // 摘要按 failureKind 分类，Popover 里给「处理建议 + 原始错误详情」。
  "mcpSettings.failure.spawnFailed": "启动失败：请检查命令与参数是否正确",
  "mcpSettings.failure.connectTimeout": "连接超时：请检查服务或增大超时时间",
  "mcpSettings.failure.toolListFailed": "工具列表读取失败：请检查服务是否正常响应",
  "mcpSettings.failure.unexpectedDisconnect": "连接意外中断：请重新连接服务",
  "mcpSettings.failure.connectionFailed": "MCP 服务器连接失败，请稍后重试。",
  "mcpSettings.failure.adviceTitle": "处理建议",
  "mcpSettings.failure.errorDetails": "错误详情",
  "mcpSettings.failure.technicalDetails": "详情",
  "mcpSettings.failureAdvice.spawnFailed":
    "请检查启动命令、工作目录、脚本路径和执行权限。Python 依赖须按依赖清单安装到该命令使用的解释器或虚拟环境中；Node MCP 需检查 Node.js 与项目依赖。修复后刷新状态。",
  "mcpSettings.failureAdvice.connectTimeout":
    "请确认服务器正在运行，检查网络和代理，并查看服务器日志。启动较慢时可核对配置的连接超时。",
  "mcpSettings.failureAdvice.toolListFailed":
    "请查看服务器日志，确认 tools/list 能正常返回 MCP 工具列表，然后刷新状态。",
  "mcpSettings.failureAdvice.unexpectedDisconnect":
    "请查看下方错误和服务器日志，检查进程是否退出、依赖是否缺失或连接是否中断，然后刷新状态。",
  "mcpSettings.failureAdvice.connectionFailed":
    "请结合下方错误检查服务器是否正在运行、配置和网络是否正确，修正后刷新状态。",
  "mcpSettings.probe": "刷新状态",
  "mcpSettings.probeFailed": "状态刷新失败，请重试",
  "mcpSettings.invalidTimeoutMs": "超时时间必须是正整数",
  "mcpSettings.form.timeoutMs": "超时时间（毫秒）",
  // 脏表单出口确认（照 ZCode offPeak.discard.* 措辞，语境改为设置表单）
  "settings.discard.title": "丢弃未保存的更改？",
  "settings.discard.description": "你对当前设置的更改将会丢失。",
  "settings.discard.confirm": "丢弃",
  // Mermaid 图表（文案照 ZCode zh-CN 的 codeBlock.mermaid.*）。
  "codeBlock.mermaid.loading": "正在渲染图表...",
  "codeBlock.mermaid.ariaLabel": "Mermaid 图表",
  "codeBlock.mermaid.openPreview": "放大查看",
  "codeBlock.mermaid.previewDescription": "可缩放和平移的 Mermaid 图表预览。",
  "codeBlock.mermaid.zoomIn": "放大",
  "codeBlock.mermaid.zoomOut": "缩小",
  "codeBlock.mermaid.zoomLevel": "缩放比例",
  "codeBlock.mermaid.zoomToPercent": "缩放到 {percent}%",
  "codeBlock.mermaid.zoomToFit": "适应窗口",
  "codeBlock.mermaid.resetZoom": "重置缩放",
  "codeBlock.mermaid.close": "关闭预览",
  // 代码块控件（文案照 ZCode codeBlock.wrapLines / copyCode；下载与全屏是本仓补充）。
  "codeBlock.wrapLines": "自动换行",
  "codeBlock.copyCode": "复制代码",
  "codeBlock.download": "下载代码",
  "codeBlock.fullscreen": "全屏查看",
  "codeBlock.closePreview": "关闭全屏",
  // ---- archives（文案照 ZCode zh-CN 的 archives.* 区块；批量引用检查依赖
  // tasks-index 服务，Vela 无对应能力）----
  "archives.search": "搜索已归档会话",
  "archives.sortLabel": "排序方式",
  "archives.sort.updated": "更新时间",
  "archives.sort.created": "创建时间",
  "archives.removedProject": "已移除项目",
  "archives.count": "{count} 个会话",
  "archives.delete": "永久删除",
  "archives.deleteTask": "永久删除“{title}”",
  "archives.deleteDescription": "会话记录将从当前设备永久删除，无法恢复。",
  // 预检确认框（照 ZCode useArchiveManagement 的单项形态；无批量引用检查）
  "archives.checking": "正在检查…",
  "archives.checkingDescription": "检查期间不会删除任何内容。可随时取消。",
  "archives.willDelete": "将删除",
  "archives.deleteItemSingle": "“{title}”：{rows} 条对话消息",
  "archives.reason.running": "任务仍在运行，请先停止任务并处理队列。",
  "archives.reason.not-found": "找不到原会话数据，未执行删除。",
  "archives.reason.not-archived": "会话已取消归档，未执行删除。",
  "archives.reason.changed": "删除范围已变化，请重新检查并确认。",
  "archives.reason.unavailable": "无法安全检查或删除，请稍后重试。",
  "archives.unarchive": "取消归档",
  "archives.loadFailed": "无法读取归档会话",
  "archives.retry": "重试",
  "archives.loading": "正在加载归档会话…",
  "archives.empty": "暂无已归档会话",
  "archives.noResults": "没有匹配的归档会话",
  "settings.modelProviderDescription":
    "管理自定义模型供应商，配置后可在聊天时选择使用。",
  "settings.modelProvider.add": "添加供应商",
  "settings.modelProvider.name": "名称",
  "settings.modelProvider.namePlaceholder": "如：智谱 GLM",
  "settings.modelProvider.baseUrl": "Base URL",
  "settings.modelProvider.baseUrlPlaceholder": "https://api.example.com/v1",
  "settings.modelProvider.apiFormat": "API 格式",
  "settings.modelProvider.apiFormat.chatCompletions":
    "Chat Completions (/chat/completions)",
  "settings.modelProvider.apiFormat.anthropicMessages":
    "Anthropic Messages (/v1/messages)",
  "settings.modelProvider.apiKey": "API Key",
  "settings.modelProvider.apiKeyPlaceholder": "输入 API Key",
  "settings.modelProvider.models": "模型列表",
  "settings.modelProvider.modelsEmpty":
    "当前没有配置模型，添加模型后可在聊天中使用。",
  "settings.modelProvider.addModel": "添加模型",
  "settings.modelProvider.modelId": "模型 ID",
  "settings.modelProvider.modelDisplayName": "显示名称",
  "settings.modelProvider.contextWindow": "上下文窗口",
  "settings.modelProvider.supportsToolCall": "工具调用",
  "settings.modelProvider.save": "保存",
  "settings.modelProvider.cancel": "取消",
  "settings.modelProvider.delete": "删除",
  "settings.modelProvider.edit": "编辑",
  "settings.modelProvider.enabled": "启用",
  "settings.modelProvider.builtinGroup": "内置供应商",
  "settings.modelProvider.customGroup": "自定义供应商",
  "settings.modelProvider.saveSuccess": "已保存",
  "settings.modelProvider.deleteConfirm": "再次点击确认删除",
  "settings.themeMode": "界面主题",
  "settings.themeModeDescription": "选择浅色、深色或跟随系统主题。",
  "settings.themeMode.light": "浅色",
  "settings.themeMode.dark": "深色",
  "settings.themeMode.system": "系统",
  "settings.appearance.interfaceTitle": "界面设置",
  "settings.appearance.interfaceDescription": "设置应用主题和界面文字大小。",
  "settings.uiFontSize": "界面字号",
  "settings.uiFontSizeDescription":
    "调整应用界面的文字大小，图标和布局尺寸不受影响。",
  "settings.about.version": "版本",
  "settings.about.platform": "平台",
  "settings.about.dataDir": "数据目录",
  "settings.search.description": "搜索设置项并跳转到对应位置",
  "settings.search.results": "搜索结果",
  "settings.search.section": "设置分类",
  "settings.modelProvider.refresh": "刷新",
  "settings.modelProvider.addProviderTitle": "添加模型供应商",
  "settings.modelProvider.addProviderDescription":
    "配置一个完全自定义的 API 端点和初始模型。",
  "settings.modelProvider.createCustomProvider": "创建自定义供应商",
  "settings.modelProvider.deleteConfirmTitle": "删除供应商“{name}”？",
  "settings.modelProvider.deleteConfirmDescription":
    "删除后将移除这条自定义 Provider 配置，当前设置页中的相关内容不会自动恢复。",
  "settings.modelProvider.deleteConfirmAction": "确认删除",
  "settings.modelProvider.modelMetadata.invalid.id": "模型 ID 不能为空",
  "settings.modelProvider.modelMetadata.invalid.contextWindow":
    "上下文窗口必须是正整数",
  "settings.modelProvider.modelsCount": "{count} 个模型",
  "vela.settings.modelsCount": "{count} 个模型",
  "vela.settings.modelIdPlaceholder": "如：gpt-5",
  "vela.settings.contextWindowPlaceholder": "留空表示未知；如 128000",
  "vela.settings.maxOutputTokens": "最大输出 Token",
  "vela.settings.maxOutputTokensPlaceholder": "留空表示使用默认预留；如 128000",
  "vela.settings.thoughtLevelsPlaceholder": "逗号分隔；留空表示未知，不提供推理档位",
  // 模型能力目录（models.dev 快照）。照 ZCode「智能配置」的语义：推荐值只投影到
  // 用户未改过的控件，不把整份推荐物化成覆盖；ZCode 的 models.dev 源已退役，
  // Vela 由用户授权改用它替代内置 Built-in Rules 做能力补全。
  "vela.settings.modelCatalog.refresh": "刷新模型目录",
  "vela.settings.modelCatalog.unavailable": "模型目录暂不可用，可手动填写模型信息。",
  "vela.settings.modelCatalog.recommended": "目录推荐（{provider}）：已自动填入未修改的字段",
  "vela.settings.modelCatalog.apply": "全部应用推荐值",
  "vela.settings.keySavedHint": "已保存密钥，留空保持不变",
  "vela.settings.providerDeleted": "供应商已删除",
  "settings.modelProvider.providerSaveSuccess": "{provider} 保存成功",
  "settings.modelProvider.providerSaveFailure": "{provider} 保存失败：{error}",
  "settings.modelProvider.empty": "暂无自定义模型供应商",
  "vela.settings.search.placeholder": "搜索设置...",
  "vela.settings.search.field": "设置项",
  "vela.settings.localeDescription": "Vela 当前仅提供简体中文界面。",
  "vela.settings.localeValue": "简体中文",
  "vela.settings.about.versionDescription": "当前安装的 Vela 桌面端版本。",
  "vela.settings.about.platformDescription": "Host 进程运行的操作系统。",
  "vela.settings.about.dataDirDescription":
    "会话、项目配置与本地数据的存储位置。",
  "vela.settings.dataSecurity": "数据安全",
  "vela.settings.encrypted": "已加密",
  "vela.settings.providerSelectHint": "选择左侧的供应商查看和编辑配置。",
  "vela.settings.providerNewTitle": "新建供应商",
  "vela.settings.providerBuiltinBadge": "内置",
  "vela.settings.providerBaseUrlHint": "留空使用官方默认地址",
  "vela.settings.providerApiKeyMissing": "尚未配置密钥",
  "vela.settings.providerSaveHint": "密钥仅在本机加密存储，保存后立即生效。",
  "vela.settings.providerDirtyHint": "有未保存的修改",
  "vela.settings.modelEditorTitle": "编辑模型",
  "vela.settings.modelNamePlaceholder": "留空则使用模型 ID",
  "vela.settings.modelTools": "支持工具调用",
  "vela.settings.modelNoTools": "不支持工具调用",
  "vela.settings.modelEnable": "启用此模型",
  "vela.settings.modelIdDuplicate": "模型 ID 重复",
  "vela.settings.providerNameRequired": "供应商名称不能为空",
  "vela.settings.baseUrlInvalid": "Base URL 必须以 http:// 或 https:// 开头",
  "vela.settings.baseUrlMalformed": "Base URL 格式不正确",
  "vela.settings.baseUrlHasCredentials":
    "请不要把账号密码写进 Base URL，密钥请填在 API Key 字段",
  "vela.settings.resetChanges": "重置修改",
  "vela.settings.copyPath": "复制路径",
  "vela.settings.copied": "已复制",
  "vela.settings.providerCannotDeleteBuiltin": "内置供应商不能删除",
  "vela.settings.builtinApiFormatHint": "内置供应商的接口格式固定，不可修改",
  "vela.settings.deleteProviderTitle": "删除供应商",
  "vela.settings.showApiKey": "显示密钥",
  "vela.settings.hideApiKey": "隐藏密钥",
} as const;

// 会话时间线与子智能体分组拆到独立文件（架构 600 行上限）；
// 合并后仍保持单一 messages 表，调用点与 MessageId 推断不变。
export const messages = {
  ...coreMessages,
  ...conversationMessages,
  ...subagentsMessages,
  ...commandCenterMessages,
} as const;

export type MessageId = keyof typeof messages;

/** 与 ZCode `intl.formatMessage` 的占位替换规则一致：`{name}` 逐处替换。 */
export function t(
  id: MessageId,
  values?: Record<string, string | number>,
): string {
  const template: string = messages[id];
  if (!values) return template;
  return template.replace(/\{(\w+)\}/g, (match, key: string) => {
    const value = values[key];
    return value === undefined ? match : String(value);
  });
}
