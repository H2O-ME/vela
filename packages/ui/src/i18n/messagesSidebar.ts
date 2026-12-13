/**
 * 侧栏文案（从 messages.ts 拆出 —— 单文件超出架构 600 行上限；
 * messages.ts 合并所有分组并保持公开入口不变）。
 *
 * 任务行阻塞交互角标与插件市场入口照 ZCode zh-CN 对应 key。
 */
export const sidebarMessages = {
  // 任务行阻塞交互角标（照 ZCode zh-CN taskList.permissionTag / userInputTag：
  // 两类等待共用同一文案，避免颜色分叉让同一状态看似不一致）。
  "taskList.permissionTag": "等待确认",
  "taskList.userInputTag": "等待确认",
  "taskList.attentionCount": "{label} · {count}",
  "taskList.pin": "置顶任务",
  "taskList.unpin": "取消置顶",
  "taskList.pinnedSection": "已置顶",
  // 列表分页（照 ZCode zh-CN taskList.showMore / showLess）。
  "taskList.showMore": "显示更多",
  "taskList.showLess": "显示更少",
  // 设置保存反馈 toast（照 ZCode SavedHint 家族）。
  "settings.savedHint": "已保存",
  "workspace.openPluginsSettings": "插件市场",
  "plugins.unavailable": "插件市场未接入",
  "plugins.empty": "暂无可用插件",
  "plugins.unavailableDescription": "Vela 尚未实现插件安装与市场仓库；技能、命令与子智能体请在设置页管理。",
} as const;
