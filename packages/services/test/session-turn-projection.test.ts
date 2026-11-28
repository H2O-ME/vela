import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConversationRow, DeltaOp } from "@vela/shared";
import { TurnProjection, type NewRowPartial } from "../src/session-turn-projection.js";

/**
 * TurnProjection 的行分段回归。
 *
 * 旧实现结算后仍保留 `streamingText` / `streamingReasoning` 引用：
 * - 工具执行完模型继续说话时，新 delta 会 append 进工具前那条已完成正文，
 *   破坏"新 response 必然新 rowId"的行模型；
 * - reasoning 永远没有 durationMs，UI 只能显示"持续了几秒"。
 */

function createWriter() {
  let nextRowId = 1;
  const rows = new Map<number, ConversationRow>();
  return {
    rows,
    writer: {
      append(partial: NewRowPartial): ConversationRow {
        const row = {
          rowId: nextRowId++,
          turnId: "turn_test",
          createdAt: Date.now(),
          ...partial,
        } as ConversationRow;
        rows.set(row.rowId, row);
        return row;
      },
      update(row: ConversationRow, _op: DeltaOp): void {
        rows.set(row.rowId, row);
      },
    },
  };
}

function rowAt(rows: Map<number, ConversationRow>, rowId: number): ConversationRow {
  const row = rows.get(rowId);
  assert.ok(row, `row ${rowId} missing`);
  return row;
}

test("工具前后两段正文/思考各自成行，结算后不再接受 append", async () => {
  const { rows, writer } = createWriter();
  const projection = new TurnProjection(writer);

  projection.onReasoningDelta("第一段思考");
  await new Promise((resolve) => setTimeout(resolve, 5));
  projection.onTextDelta("工具前正文");
  projection.onToolInputStart({ toolCallId: "tc1", toolName: "Bash" });
  projection.onToolCallStarted({ toolCallId: "tc1", startedAt: Date.now() });
  projection.onToolCallResult({
    toolCallId: "tc1",
    result: { success: true, content: "ok" },
    duration: 1,
  });
  projection.onReasoningDelta("第二段思考");
  projection.onTextDelta("工具后正文");
  projection.settle("complete");

  assert.equal(rows.size, 5);
  const reasoning1 = rowAt(rows, 1);
  if (reasoning1.kind !== "reasoning") assert.fail("row 1 should be reasoning");
  assert.equal(reasoning1.text, "第一段思考");
  assert.equal(reasoning1.state, "complete");
  assert.equal(typeof reasoning1.durationMs, "number");

  const text1 = rowAt(rows, 2);
  if (text1.kind !== "assistantText") assert.fail("row 2 should be assistantText");
  assert.equal(text1.text, "工具前正文");
  assert.equal(text1.state, "complete");

  const tool = rowAt(rows, 3);
  if (tool.kind !== "toolCall") assert.fail("row 3 should be toolCall");
  assert.equal(tool.status, "success");

  const reasoning2 = rowAt(rows, 4);
  if (reasoning2.kind !== "reasoning") assert.fail("row 4 should be reasoning");
  assert.equal(reasoning2.text, "第二段思考");
  assert.equal(reasoning2.state, "complete");

  // 工具后 response 必须是新行，而不是追加到 text1。
  const text2 = rowAt(rows, 5);
  if (text2.kind !== "assistantText") assert.fail("row 5 should be assistantText");
  assert.equal(text2.text, "工具后正文");
  assert.equal(text2.state, "complete");
});

test("settle(interrupted) 把未终态工具行收为 cancelled 且不伪造 error", () => {
  const { rows, writer } = createWriter();
  const projection = new TurnProjection(writer);

  projection.onToolInputStart({ toolCallId: "tc1", toolName: "Bash" });
  projection.onToolCallStarted({ toolCallId: "tc1", startedAt: Date.now() });
  projection.settle("interrupted");

  const tool = rowAt(rows, 1);
  if (tool.kind !== "toolCall") assert.fail("row 1 should be toolCall");
  assert.equal(tool.status, "cancelled");
  assert.equal(tool.error, undefined);
  assert.equal(typeof tool.endedAt, "number");
});

test("settle(failed/complete) 把未终态工具行收为 error 并带 lifecycle 错误码", () => {
  for (const outcome of ["failed", "complete"] as const) {
    const { rows, writer } = createWriter();
    const projection = new TurnProjection(writer);

    projection.onToolInputStart({ toolCallId: "tc1", toolName: "Bash" });
    projection.settle(outcome);

    const tool = rowAt(rows, 1);
    if (tool.kind !== "toolCall") assert.fail("row 1 should be toolCall");
    assert.equal(tool.status, "error");
    assert.equal(tool.error?.code, "fault.runtime.toolLifecycleIncomplete");
    assert.equal(typeof tool.endedAt, "number");
  }
});

test("usage 按模型轮累计，null 不清空已有值", () => {
  const { writer } = createWriter();
  const projection = new TurnProjection(writer);

  projection.onUsage({ inputTokens: 10, outputTokens: 5 });
  projection.onUsage({ inputTokens: 20, outputTokens: 7 });
  assert.deepEqual(projection.currentUsage(), { inputTokens: 30, outputTokens: 12 });

  projection.onUsage({ inputTokens: null, outputTokens: 3 });
  assert.deepEqual(projection.currentUsage(), { inputTokens: 30, outputTokens: 15 });
});
