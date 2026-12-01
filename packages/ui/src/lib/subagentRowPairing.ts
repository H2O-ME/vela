import type { ConversationRow, ConversationRowOf } from "@vela/shared";

/**
 * Agent 工具行 ↔ subagent 行配对（照 ZCode `conversationAssistantWorkItems.ts`
 * 的 `pairSubagentRows` 逐条移植）。
 *
 * 修复原因：subagent 行由子智能体镜像事件产生，按调度顺序到达；Agent 工具行
 * 按模型输出顺序到达。并发 spawn 时 FIFO 配对会把一个 agent 的 childSessionId
 * 拼到另一个工具行上。ZCode 用 `parentToolCallId` 精确配对，Vela 照做。
 *
 * 仅对缺少 parentToolCallId 的历史数据保留"同 turn 唯一剩余一对"的无歧义兼容。
 */
const SUBAGENT_TOOL_NAMES = new Set(["Agent", "Task", "subagent"]);

function isAgentToolCallRow(row: ConversationRow): row is ConversationRowOf<"toolCall"> {
  return row.kind === "toolCall" && SUBAGENT_TOOL_NAMES.has(row.toolName);
}

export interface SubagentPairing {
  /** Agent 工具行 rowId → 配对的 subagent 行。 */
  byToolRowId: Map<number, ConversationRowOf<"subagent">>;
  /** 已被配对消费的 subagent 行 rowId（渲染时跳过，不单独成行）。 */
  claimedRowIds: Set<number>;
}

export function pairSubagentRows(rows: readonly ConversationRow[]): SubagentPairing {
  const byToolRowId = new Map<number, ConversationRowOf<"subagent">>();
  const claimedRowIds = new Set<number>();
  const agentToolByTurnAndCallId = new Map<string, ConversationRowOf<"toolCall">>();
  const agentToolRows: ConversationRowOf<"toolCall">[] = [];
  const subagentRows: ConversationRowOf<"subagent">[] = [];
  const legacySubagentRows: ConversationRowOf<"subagent">[] = [];

  for (const row of rows) {
    if (isAgentToolCallRow(row)) {
      agentToolRows.push(row);
      agentToolByTurnAndCallId.set(`${row.turnId}\0${row.toolCallId}`, row);
    } else if (row.kind === "subagent") {
      subagentRows.push(row);
    }
  }
  for (const row of subagentRows) {
    if (!row.parentToolCallId) {
      legacySubagentRows.push(row);
      continue;
    }
    const host = agentToolByTurnAndCallId.get(`${row.turnId}\0${row.parentToolCallId}`);
    if (host && host.turnId === row.turnId && !byToolRowId.has(host.rowId)) {
      byToolRowId.set(host.rowId, row);
      claimedRowIds.add(row.rowId);
    }
  }

  // 历史兼容：同 turn 恰好一对未配对的 Agent 工具行 + subagent 行。
  const remainingAgentToolsByTurn = new Map<string, ConversationRowOf<"toolCall">[]>();
  for (const row of agentToolRows) {
    if (byToolRowId.has(row.rowId)) continue;
    const turnRows = remainingAgentToolsByTurn.get(row.turnId);
    if (turnRows) turnRows.push(row);
    else remainingAgentToolsByTurn.set(row.turnId, [row]);
  }
  const legacyByTurn = new Map<string, ConversationRowOf<"subagent">[]>();
  for (const row of legacySubagentRows) {
    const turnRows = legacyByTurn.get(row.turnId);
    if (turnRows) turnRows.push(row);
    else legacyByTurn.set(row.turnId, [row]);
  }
  for (const [turnId, subagents] of legacyByTurn) {
    const toolRows = remainingAgentToolsByTurn.get(turnId);
    if (toolRows?.length !== 1 || subagents.length !== 1) continue;
    const host = toolRows[0];
    const subagent = subagents[0];
    if (!host || !subagent) continue;
    byToolRowId.set(host.rowId, subagent);
    claimedRowIds.add(subagent.rowId);
  }

  return { byToolRowId, claimedRowIds };
}
