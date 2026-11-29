import type { ConversationRow } from "@vela/shared";

/**
 * 工作项可见性：空白正文段不算一行。
 *
 * 原因（实机复现）：部分 provider（如 Agnes-2.5-Flash）会在思考与工具调用之间
 * 单独流出一个只有换行的 text part，runtime 照协议落成真实的 assistantText 行
 * （`"\n\n"`）。这类行没有可读内容，但渲染层仍会给它一个 DOM 工作项：
 * - 外层 `[data-conversation-work-items]` 的 16px 节奏（gap-1 + padding-top 12px）
 *   会把它算进去，工具行之间凭空多出两段间距；
 * - 它还会切断 `groupWorkRows` 的连续分组，reasoning + tool 无法折叠成
 *   ZCode 的组统计行，界面退化成一行一个工具。
 *
 * ZCode 对齐依据：`buildAssistantWorkRenderItems` 在分组前先过滤不可见的
 * reasoning 行（`row.text.length > 0`），正文是分组边界；空白正文不是正文。
 * 过滤只发生在渲染/分组，协议行与历史水合保持不变（不丢 token、不改 seq）。
 */
export function isVisibleWorkRow(row: ConversationRow): boolean {
  return row.kind !== "assistantText" || row.text.trim().length > 0;
}
