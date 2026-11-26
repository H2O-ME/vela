import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConversationRow, DeltaOp } from "@vela/shared";
import { EMPTY_CONTROL, applyDelta } from "../src/store/workbench.js";

/**
 * 会话投影 reducer 的协议语义测试。
 *
 * 这是 `zcode-protocol-v4/apply.ts` 的宿主化改写，语义必须逐条成立：
 * - `state.updated` 键级整体替换；
 * - 未加载 rowId 的 upsert/delta 是 no-op；
 * - `row.removed` 删除 fromRowId 及之后全部行，并正确收缩 totalCount；
 * - `row.delta` 按 path 落到正确字段（output.text 是对象内字段）。
 *
 * 这些规则曾经各写错一次，表现分别是"切会话状态不回"、"迟到的 upsert
 * 复活已删除分支"、"工具输出增量丢字"。
 */

type ProjectionState = Parameters<typeof applyDelta>[0];

function baseState(): ProjectionState {
  return {
    rows: [],
    totalCount: 0,
    firstRowId: null,
    control: EMPTY_CONTROL,
    meta: { title: "", titleSource: "default" },
    usage: {
      contextWindow: null,
      cumulative: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    },
    pendingInteractions: [],
    revision: 0,
  };
}

function turnHeader(rowId: number): ConversationRow {
  return {
    rowId,
    turnId: "turn_1",
    createdAt: 1,
    kind: "turnHeader",
    origin: "userInput",
    state: "running",
    startedAt: 1,
  };
}

function assistantText(rowId: number, text: string): ConversationRow {
  return {
    rowId,
    turnId: "turn_1",
    createdAt: 1,
    kind: "assistantText",
    text,
    state: "streaming",
  };
}

function applyAll(state: ProjectionState, deltas: DeltaOp[]): ProjectionState {
  return deltas.reduce(applyDelta, state);
}

test("row.appended advances totalCount and seeds firstRowId", () => {
  const state = applyAll(baseState(), [
    { op: "row.appended", row: turnHeader(1) },
    { op: "row.appended", row: assistantText(2, "hi") },
  ]);
  assert.equal(state.rows.length, 2);
  assert.equal(state.totalCount, 2);
  assert.equal(state.firstRowId, 1);
});

test("row.upserted for an unloaded row is a no-op", () => {
  const before = applyAll(baseState(), [{ op: "row.appended", row: turnHeader(1) }]);
  const after = applyDelta(before, { op: "row.upserted", row: assistantText(9, "late") });
  // 迟到的 upsert 绝不能把已删除分支的行"复活"到末尾。
  assert.equal(after, before);
});

test("row.delta appends text only to the matching row kind", () => {
  const state = applyAll(baseState(), [
    { op: "row.appended", row: turnHeader(1) },
    { op: "row.appended", row: assistantText(2, "Hello") },
    { op: "row.delta", rowId: 2, path: "text", append: " world" },
  ]);
  const row = state.rows[1];
  assert.equal(row?.kind, "assistantText");
  if (row?.kind === "assistantText") assert.equal(row.text, "Hello world");
});

test("row.delta output.text appends inside the ToolOutput object", () => {
  const toolRow: ConversationRow = {
    rowId: 3,
    turnId: "turn_1",
    createdAt: 1,
    kind: "toolCall",
    toolCallId: "call_1",
    toolName: "Bash",
    status: "running",
    inputText: "",
    output: { text: "part-1" },
  };
  const state = applyAll(baseState(), [
    { op: "row.appended", row: toolRow },
    { op: "row.delta", rowId: 3, path: "output.text", append: "-part-2" },
  ]);
  const row = state.rows[0];
  assert.equal(row?.kind, "toolCall");
  if (row?.kind === "toolCall") assert.equal(row.output?.text, "part-1-part-2");
});

test("row.removed drops the branch and shrinks totalCount", () => {
  const state = applyAll(baseState(), [
    { op: "row.appended", row: turnHeader(1) },
    { op: "row.appended", row: assistantText(2, "old") },
    { op: "row.appended", row: assistantText(3, "new") },
    { op: "row.removed", fromRowId: 2 },
  ]);
  assert.deepEqual(state.rows.map((row) => row.rowId), [1]);
  assert.equal(state.totalCount, 1);
  assert.equal(state.firstRowId, 1);
});

test("removing the entire branch resets window anchors", () => {
  const state = applyAll(baseState(), [
    { op: "row.appended", row: turnHeader(5) },
    { op: "row.removed", fromRowId: 5 },
  ]);
  assert.deepEqual(state.rows, []);
  assert.equal(state.totalCount, 0);
  assert.equal(state.firstRowId, null);
});

test("state.updated replaces whole keys and never deep-merges", () => {
  const state = applyAll(baseState(), [
    {
      op: "state.updated",
      patch: {
        revision: 7,
        control: {
          phase: "running",
          sessionEnded: false,
          canStop: true,
          stopState: "stoppable",
          stopTargetKind: "assistant",
          lastError: null,
        },
        meta: { title: "renamed", titleSource: "custom" },
        pendingInteractions: [],
      },
    },
    {
      op: "state.updated",
      // 只带 meta：control/usage 必须保持上一次的完整值，不被深合并或清空。
      patch: { meta: { title: "again", titleSource: "custom" } },
    },
  ]);
  assert.equal(state.control.canStop, true);
  assert.equal(state.control.phase, "running");
  assert.equal(state.meta.title, "again");
  assert.equal(state.revision, 7);
  assert.equal(state.usage.cumulative.inputTokens, 0);
});
