/**
 * 界面文案（简体中文）。
 *
 * key 直接采用 ZCode `packages/ui/src/i18n/locales/zh-CN.ts` 的 message id，
 * 值逐条取自同一文件；这样后续补 en-US 或其他语言时，组件不需要改调用点。
 *
 * Vela 独有、ZCode 没有对应 key 的文案集中在文件末尾的 `vela.*` 分组，
 * 命名同样遵循 `模块.语义` 的格式。
 */

export const messages = {
  // ---- common ----
  "common.loading": "加载中...",
  "common.close": "关闭",
  "common.cancel": "取消",
  "common.confirm": "确认",
  "common.edit": "编辑",
  "common.save": "保存",

  // ---- task list / sidebar ----
  "taskList.title": "任务列表",
  "taskList.newThread": "新建任务",
  "taskList.untitled": "新任务",
  "taskList.noTasks": "暂无任务",
  "taskList.justNow": "刚刚",
  "taskList.minutesAgo": "{minutes}分",
  "taskList.hoursAgo": "{hours}小时",
  "taskList.daysAgo": "{days}天",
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
  "workspaceSidebar.addProject": "添加项目",
  "settings.title": "设置",

  // ---- draft / composer ----
  "chat.empty.greeting.morningEarly": "早上好呀，新的一天开始啦",
  "chat.empty.greeting.morning": "上午好呀，有什么想让我帮忙的吗",
  "chat.empty.greeting.noon": "中午好呀，要不要先休息一下",
  "chat.empty.greeting.afternoon": "下午好呀，接下来交给我吧",
  "chat.empty.greeting.evening": "晚上好呀，今天辛苦啦",
  "chat.empty.greeting.lateNight": "夜深啦，别忘了照顾好自己哦",
  "chat.placeholder.newTask": "向 Vela 提问，描述你想完成的任务",
  "chat.placeholder.noSession": "新建任务后开始输入",
  "chat.input.enterToSend": "Enter 发送 · Shift+Enter 换行",
  "chat.input.awaitingApproval": "等待你的确认",
  "chat.send": "发送",
  "chat.stop": "停止",
  // ZCode 工具栏 / 权限模式文案（`chat-input-toolbar/display-help.ts` 与 zh-CN 逐条对齐）。
  "chat.toolbar.model.label": "选择模型",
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
  "vela.terminal.exited": "[进程已退出{code}]",
  "vela.terminal.startFailed": "[终端启动失败：{message}]",
  "vela.window.minimize": "最小化",
  "vela.window.maximize": "最大化",
  "vela.window.restore": "还原",
  "workspace.closeTerminal": "关闭终端",
  "workspace.openSidePane": "打开侧边面板",
  "workspace.closeSidePane": "收起侧边面板",
  "workspace.connecting": "连接中",
  "workspace.untitled": "新任务",
  "vela.noProjectSelected": "未选择项目",
  "vela.addProjectHint": "从左侧添加一个本地文件夹开始。",
  "vela.readyTitle": "准备就绪",
  "vela.readyHint": "在此项目中新建任务，开始与 Agent 协作。",
  "vela.describeTask": "描述你想完成的任务。",
  "vela.emptyProjects": "添加一个本地项目文件夹以开始任务。",
  "vela.openFolder": "打开文件夹",
  "vela.selectProject": "选择项目",
  "vela.providerNoModels": "所选 Provider 还没有配置模型。",
  "vela.providerNoApiKey": "还没有配置 API Key，请先在设置中完成配置再发送消息。",

  // ---- file manager / file tree / preview ----
  "fileManager.title": "文件",
  "fileManager.empty": "从目录中选择一个文件",
  "fileManager.showNavigation": "显示文件导航",
  "fileManager.hideNavigation": "收起文件导航",
  "fileManager.closePreview": "关闭预览",
  "vela.sidePanel": "侧边面板",
  "vela.preview.tooLargeDescription": "{size} — 预览上限 {limit}。",
  "codeViewer.loadingFile": "正在读取文件...",
  "codeViewer.fileMissing": "文件不存在，或当前环境无法访问该路径。",
  "codeViewer.binary": "当前文件看起来像二进制内容，暂不支持代码预览。",
  "codeViewer.fileTooLarge": "文件过大，暂不支持预览。",
  "codeViewer.loadFailed": "无法读取此文件",
  "vela.fileTree.refresh": "刷新文件",
  "vela.fileTree.readError": "无法读取此文件夹",
  "vela.fileTree.loading": "正在加载文件...",
  "vela.fileTree.empty": "此文件夹为空",
  "vela.fileTree.loadingRow": "加载中",

  // ---- conversation timeline ----
  "chat.reasoning.thought": "思考",
  "chat.turn.running": "处理中",
  "chat.turn.completedSuccess": "已完成",
  "chat.turn.completedInterrupted": "已停止",
  "chat.turn.failed": "失败",
  "chat.status.interrupted": "已停止",
  "chat.status.failed": "失败",
  "chat.row.unreadable": "无法读取此行（kind: {kind}）",
  "chat.toolCall.input": "输入",
  "chat.toolCall.output": "输出",
  "chat.toolCall.error": "错误",
  "chat.toolCall.truncatedOutput": "输出已截断（共 {bytes} 字节）",
  "chat.toolCall.groupCount": "{count} 个工具调用",
  "chat.toolCall.status.inputStreaming": "准备中",
  "chat.toolCall.status.pendingApproval": "等待中",
  "chat.toolCall.status.running": "运行中",
  "chat.toolCall.status.success": "完成",
  "chat.toolCall.status.error": "失败",
  "chat.toolCall.status.cancelled": "已取消",
  "chat.contextCompaction.started": "正在压缩上下文",
  "chat.contextCompaction.completed": "上下文已压缩",
  "chat.contextCompaction.skipped": "上下文已是最新，无需压缩",
  "chat.contextCompaction.interrupted": "上下文压缩已中断",
  "chat.contextCompaction.failed": "上下文压缩失败",

  // ---- permission ----
  "chat.permission.title": "需要权限",
  "chat.permission.required": "需要权限：{toolName}",
  "chat.permission.fallbackSummary": "该工具可能修改工作区或执行命令。",
  "chat.permission.deny": "拒绝",
  "chat.permission.allowForSession": "允许本会话",
  "chat.permission.approve": "允许",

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
} as const;

export type MessageId = keyof typeof messages;

/** 与 ZCode `intl.formatMessage` 的占位替换规则一致：`{name}` 逐处替换。 */
export function t(id: MessageId, values?: Record<string, string | number>): string {
  const template: string = messages[id];
  if (!values) return template;
  return template.replace(/\{(\w+)\}/g, (match, key: string) => {
    const value = values[key];
    return value === undefined ? match : String(value);
  });
}