import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConversationRow } from "@vela/shared";
import { isVisibleWorkRow } from "../src/lib/conversationRowVisibility.js";

/**
 * 工作项可见性：空白 assistantText 段（provider 的换行 part）不占位。
 *
 * 实机 bug：Agnes 等模型在 reasoning 与 tool 之间流出 "\n\n"，行本身落库，
 * 渲染层把它当工作项 → 工具行间多出两段 16px 节奏、连续分组被切断。
 */

function textRow(text: string): ConversationRow {
  return {
    rowId: 1,
    turnId: "turn_1",
    createdAt: 1,
    kind: "assistantText",
    text,
    state: "complete",
  };
}

test("空白与纯换行的正文行不可见", () => {
  assert.equal(isVisibleWorkRow(textRow("")), false);
  assert.equal(isVisibleWorkRow(textRow("\n\n")), false);
  assert.equal(isVisibleWorkRow(textRow("  \n\t ")), false);
});

test("有内容的正文行可见", () => {
  assert.equal(isVisibleWorkRow(textRow("好的")), true);
  assert.equal(isVisibleWorkRow(textRow("\n\n当前可用工具")), true);
});

test("空的流式思考不占位，首字到达或结束后保留思考行", () => {
  const reasoning: ConversationRow = {
    rowId: 2,
    turnId: "turn_1",
    createdAt: 1,
    kind: "reasoning",
    text: "",
    state: "complete",
  };
  assert.equal(isVisibleWorkRow({ ...reasoning, state: "streaming" }), false);
  assert.equal(isVisibleWorkRow({ ...reasoning, state: "streaming", text: "分析" }), true);
  assert.equal(isVisibleWorkRow(reasoning), true);
});
