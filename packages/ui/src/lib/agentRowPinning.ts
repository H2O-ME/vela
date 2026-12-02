import {
  isSubagentDispatchToolName,
  type ConversationRow,
  type ConversationRowOf,
} from "@vela/shared";
import { pairSubagentRows } from "./subagentRowPairing.js";

/**
 * 轮内 Agent 工具行的可见性划分。
 *
 * 相同点（照 ZCode）：`agentToolCall` 是独立 render item / 统计组边界，
 * `conversationAssistantWorkItems.groupConsecutiveAssistantSummaries` 不把它折进
 * 「已查阅 N 项」；配对消费 subagent 行的规则也与 ZCode 一致。
 *
 * **确认的产品偏离**：ZCode 的 Agent 行仍留在 `assistantHistoryRows` 中，
 * 有最终正文的完成轮默认收起时会随历史一起隐藏。Vela 这里把它 pin 到折叠区外
 * 始终可见——用户明确反馈「会话里看不到 Agent 工具行、点不开右侧面板」，且单机
 * 桌面没有 ZCode 的工作流导航/多段工作区作为替代入口，子代理运行过程是主要观察
 * 对象。因此不逐字照搬 ZCode 的折叠位置，只对齐它的「独立成行」与配对语义。
 *
 * 修复依据（第二轮）：pin 出去的行必须**连同配对的 subagent 行一起**带出去。
 * ZCode 的 `ConversationAgentToolCallRow` 消费的是 `item.subagentRow`，身份、
 * childSessionId 都从它读；只把工具行移动位置而不传配对数据，会让行上的
 * childSessionId 退化成 output 文本兜底，表现为"工具行看得见但点不开右侧面板"。
 * 因此在 pin 划分处一次性完成配对，产出 `{ row, subagentRow }`，折叠区与 pin 区
 * 共用同一份配对结果，避免重复配对和串台。
 */
export interface PinnedAgentRow {
  /** 独立的 Agent 工具行。 */
  row: ConversationRowOf<"toolCall">;
  /** 同轮精确配对的 subagent 行（ZCode `item.subagentRow`）。 */
  subagentRow?: ConversationRowOf<"subagent">;
}

export interface PinnedAgentRows<T extends ConversationRow> {
  /** 始终可见的 Agent 工具行（折叠区外）。 */
  pinned: PinnedAgentRow[];
  /** 折叠区的行（已排除 pinned 与被配对消费的 subagent 行）。 */
  history: T[];
}

export function splitPinnedAgentRows<T extends ConversationRow>(
  visibleRows: readonly T[],
  finalText: T | undefined,
): PinnedAgentRows<T> {
  const beforeFinal = finalText ? visibleRows.slice(0, -1) : visibleRows;
  // 一次配对同时服务两区：pin 行直接拿到 subagentRow，history 排除被消费的镜像行。
  const pairing = pairSubagentRows(visibleRows);
  const pinned: PinnedAgentRow[] = beforeFinal
    .filter(
      (row): row is T & ConversationRowOf<"toolCall"> =>
        row.kind === "toolCall" && isSubagentDispatchToolName(row.toolName),
    )
    .map((row) => ({
      row,
      subagentRow: pairing.byToolRowId.get(row.rowId),
    }));
  const pinnedIds = new Set(pinned.map((item) => item.row.rowId));
  const history = beforeFinal.filter(
    (row) => !pinnedIds.has(row.rowId) && !pairing.claimedRowIds.has(row.rowId),
  );
  return { pinned, history };
}
