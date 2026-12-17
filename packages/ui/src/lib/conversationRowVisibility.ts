import type { ConversationRow } from "@vela/shared";

/** 工作项是否处于运行中（照 ZCode conversationTurnRenderUnits 的 running 判定）。 */
export function isRowRunning(row: ConversationRow): boolean {
  switch (row.kind) {
    case "assistantText":
    case "reasoning":
      return row.state === "streaming";
    case "toolCall":
      return (
        row.status === "inputStreaming" ||
        row.status === "pendingApproval" ||
        row.status === "running"
      );
    case "timelineMarker":
      return row.marker.status === "running";
    // 同轮仍在运行的 subagent 行算运行中（ZCode conversationTurnRenderUnits）。
    case "subagent":
      return row.status === "running";
    case "unreadable":
    // turnHeader / userInput / systemReminder 是容器/隐藏行，不算"运行中工作项"。
    case "turnHeader":
    case "userInput":
    case "systemReminder":
      return false;
  }
}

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
 * 对应 ZCode v4/conversationAssistantWorkItems 的 buildAssistantWorkRenderItems：
 * 流式思考首字到达前不占位，完成态即使没有正文也能显示思考耗时。
 */
export function isVisibleWorkRow(row: ConversationRow): boolean {
  if (row.kind === "reasoning") return row.state !== "streaming" || row.text.length > 0;
  return row.kind !== "assistantText" || /\S/u.test(row.text);
}
