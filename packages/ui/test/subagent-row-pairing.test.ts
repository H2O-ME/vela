import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  ConversationRow,
  ConversationRowOf,
} from "@vela/shared";
import { pairSubagentRows } from "../src/lib/subagentRowPairing.js";

/**
 * Agent 工具行 ↔ subagent 行配对（照 ZCode conversationAssistantWorkItems
 * 的 pairSubagentRows 行为）：并发 spawn 必须按 parentToolCallId 精确配对，
 * 不能按到达顺序 FIFO 串台。
 */
function agentToolRow(rowId: number, toolCallId: string, turnId = "turn_1"): ConversationRow {
  return {
    rowId,
    turnId,
    createdAt: rowId,
    kind: "toolCall",
    toolCallId,
    toolName: "Agent",
    status: "success",
    inputText: "{}",
    input: { subagent_type: "Explore", description: "task" },
  };
}

function subagentRow(
  rowId: number,
  parentToolCallId: string | undefined,
  childSessionId: string,
  turnId = "turn_1",
): ConversationRowOf<"subagent"> {
  return {
    rowId,
    turnId,
    createdAt: rowId,
    kind: "subagent",
    ...(parentToolCallId ? { parentToolCallId } : {}),
    subagentType: "Explore",
    status: "running",
    summaryText: "task",
    childSessionId,
  };
}

test("按 parentToolCallId 精确配对，不串台", () => {
  // 工具行顺序 call_a, call_b；subagent 行到达顺序反过来（调度异步）。
  const rows = [
    agentToolRow(1, "call_a"),
    agentToolRow(2, "call_b"),
    subagentRow(3, "call_b", "ses_b"),
    subagentRow(4, "call_a", "ses_a"),
  ];
  const pairing = pairSubagentRows(rows);
  assert.equal(pairing.byToolRowId.get(1)?.childSessionId, "ses_a");
  assert.equal(pairing.byToolRowId.get(2)?.childSessionId, "ses_b");
  assert.deepEqual([...pairing.claimedRowIds].sort(), [3, 4]);
});

test("跨 turn 不配对（parentToolCallId 相同但 turnId 不同）", () => {
  const rows = [
    agentToolRow(1, "call_1", "turn_1"),
    subagentRow(2, "call_1", "ses_2", "turn_2"),
  ];
  const pairing = pairSubagentRows(rows);
  assert.equal(pairing.byToolRowId.size, 0);
  // 历史兼容只在"同 turn 恰好一对"时生效，这里各 turn 只有单边，不配对。
  assert.equal(pairing.claimedRowIds.size, 0);
});

test("历史数据无 parentToolCallId：同 turn 唯一一对才配对", () => {
  const one = pairSubagentRows([
    agentToolRow(1, "call_1"),
    subagentRow(2, undefined, "ses_1"),
  ]);
  assert.equal(one.byToolRowId.get(1)?.childSessionId, "ses_1");

  // 同 turn 两个工具 + 一个无 id subagent → 有歧义，不配对。
  const ambiguous = pairSubagentRows([
    agentToolRow(1, "call_1"),
    agentToolRow(2, "call_2"),
    subagentRow(3, undefined, "ses_1"),
  ]);
  assert.equal(ambiguous.byToolRowId.size, 0);
  assert.equal(ambiguous.claimedRowIds.size, 0);
});

test("非 Agent 工具行不参与配对", () => {
  const readRow: ConversationRow = {
    ...agentToolRow(1, "call_1"),
    toolName: "Read",
  };
  const pairing = pairSubagentRows([readRow, subagentRow(2, "call_1", "ses_1")]);
  assert.equal(pairing.byToolRowId.size, 0);
});
