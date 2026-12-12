/**
 * Mermaid 文案（从 messages.ts 拆出 —— 单文件超出架构 600 行上限；
 * messages.ts 合并所有分组并保持公开入口不变）。
 *
 * 文案照 ZCode zh-CN 的 codeBlock.mermaid.*。
 */
export const mermaidMessages = {
  "codeBlock.mermaid.loading": "正在渲染图表...",
  "codeBlock.mermaid.ariaLabel": "Mermaid 图表",
  "codeBlock.mermaid.openPreview": "放大查看",
  "codeBlock.mermaid.previewDescription": "可缩放和平移的 Mermaid 图表预览。",
} as const;
