/**
 * 命令中心文案（从 messages.ts 拆出 —— messages.ts 接近架构 600 行上限）。
 *
 * `quickPick.*` / `commandCenter.*` 逐条照 ZCode
 * `packages/ui/src/i18n/locales/zh-CN.ts`；Vela 独有的加载态文案放
 * `vela.commandCenter.*`。
 */
export const commandCenterMessages = {
  "quickPick.title": "命令面板",
  "quickPick.description": "搜索并执行当前工作区可用的命令。",
  "quickPick.placeholder": "输入命令",
  "quickPick.empty": "没有找到匹配命令。",
  "quickPick.commandFailed": "命令执行失败：{error}",
  "quickPick.section.suggested": "建议",
  "quickPick.section.panels": "面板",
  "quickPick.section.configure": "配置",
  "quickPick.command.newTask": "新任务",
  "quickPick.command.openWorkspace": "打开工作区",
  "quickPick.command.settings": "设置",
  "quickPick.command.switchThemeToDark": "切换主题到深色",
  "quickPick.command.switchThemeToLight": "切换主题到浅色",
  "quickPick.command.mcpServers": "MCP 服务器",
  "quickPick.command.skills": "技能",
  "quickPick.command.toggleSidebar": "切换侧边栏",
  "quickPick.command.toggleTerminal": "切换终端",
  "quickPick.command.addTerminalTab": "添加终端标签",
  "commandCenter.placeholder": "搜索操作、任务或文件",
  "commandCenter.open": "搜索",
  "commandCenter.noResults": "暂无相关结果",
  "commandCenter.scopeTabs": "命令中心范围",
  "commandCenter.scope.all": "全部",
  "commandCenter.scope.commands": "操作",
  "commandCenter.scope.conversations": "任务",
  "commandCenter.scope.files": "文件",
  "commandCenter.history": "搜索历史",
  "commandCenter.clearHistory": "清除搜索历史",
  "commandCenter.expandHistory": "展开搜索历史",
  "commandCenter.collapseHistory": "折叠搜索历史",
  "commandCenter.section.recentChanges": "最近变更",
  "commandCenter.section.recentTasks": "最近任务",
  "commandCenter.section.commands": "快捷入口",
  "commandCenter.section.conversations": "任务",
  "commandCenter.section.files": "文件",
  "commandCenter.empty.recentChanges": "当前任务暂无最近变更",
  "commandCenter.empty.recentTasks": "暂无最近任务",
  "commandCenter.moreResults": "查看更多结果",
  // Vela 补充：ZCode 复用了 taskSearch.loading / sidePane.openFileLoading，
  // Vela 没有这两个 key，放在这里避免与已有文案冲突。
  "vela.commandCenter.loading": "搜索中…",
  "vela.commandCenter.loadingFiles": "正在读取文件索引…",
} as const;
