import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConversationRow } from "@vela/shared";
import {
  buildPreviewText,
  buildTurnNavigatorItems,
  resolveActiveQueryRowId,
} from "../src/lib/turnNavigator.js";

/**
 * 轮导航目录重构（照 ZCode `conversationTurnNavigatorHelpers` 的语义）：
 * 目录按用户 query 建项，助手预览属于整轮；active 取视口顶部最近的一条。
 */

const labels = {
  emptyAssistant: "暂无助手正文",
  runningAssistant: "助手仍在工作",
  userFallback: "用户输入",
};

let rowId = 0;
function row(input: Record<string, unknown>): ConversationRow {
  rowId += 1;
  return { ...input, rowId, createdAt: rowId } as unknown as ConversationRow;
}

function header(turnId: string, state: "running" | "completedSuccess") {
  return row({
    kind: "turnHeader",
    turnId,
    origin: "userInput",
    state,
    startedAt: 1,
  });
}

function userInput(turnId: string, text: string) {
  return row({ kind: "userInput", turnId, text });
}

function assistant(turnId: string, text: string) {
  return row({ kind: "assistantText", turnId, text, state: "complete" });
}

test("每个用户 query 一项，助手预览按整轮聚合", () => {
  const rows: ConversationRow[] = [
    header("t1", "completedSuccess"),
    userInput("t1", "第一条问题"),
    assistant("t1", "第一段回答\n\n第二段回答"),
    userInput("t1", "第二条问题"),
  ];
  const items = buildTurnNavigatorItems(rows, labels);

  assert.equal(items.length, 2);
  assert.deepEqual(
    items.map((item) => item.userPreview),
    ["第一条问题", "第二条问题"],
  );
  // 第二条 query 还没有自己的回答，但同轮已有正文：预览仍取该轮结果。
  assert.equal(items[1]!.assistantPreview, "第一段回答\n第二段回答");
  assert.equal(items[1]!.assistantPreviewKind, "text");
  assert.equal(items[0]!.isRunning, false);
});

test("运行轮只把最后一条 query 标成 running；无正文时给运行态文案", () => {
  const rows: ConversationRow[] = [
    header("t1", "running"),
    userInput("t1", "先做 A"),
    userInput("t1", "再做 B"),
  ];
  const items = buildTurnNavigatorItems(rows, labels);

  assert.deepEqual(
    items.map((item) => item.isRunning),
    [false, true],
  );
  assert.equal(items[1]!.assistantPreview, "助手仍在工作");
  assert.equal(items[1]!.assistantPreviewKind, "running");
});

test("已完成但没有助手正文时用空态文案", () => {
  const rows: ConversationRow[] = [
    header("t1", "completedSuccess"),
    userInput("t1", "只有问题"),
  ];
  const [item] = buildTurnNavigatorItems(rows, labels);
  assert.equal(item!.assistantPreview, "暂无助手正文");
  assert.equal(item!.assistantPreviewKind, "empty");
});

test("冷快照截掉 turnHeader：按 turnId 合成目录，不丢 query", () => {
  const rows: ConversationRow[] = [
    userInput("t9", "中段问题"),
    assistant("t9", "回答"),
  ];
  const items = buildTurnNavigatorItems(rows, labels);
  assert.equal(items.length, 1);
  assert.equal(items[0]!.turnId, "t9");
  assert.equal(items[0]!.assistantPreview, "回答");
});

test("空 query 文本回落到用户输入文案", () => {
  const items = buildTurnNavigatorItems(
    [header("t1", "completedSuccess"), userInput("t1", "   ")],
    labels,
  );
  assert.equal(items[0]!.userPreview, "用户输入");
});

test("预览折叠空白、最多两段并截断", () => {
  assert.equal(buildPreviewText(["a  b\n c"], "fallback"), "a b c");
  assert.equal(
    buildPreviewText(["第一段\n\n第二段\n\n第三段"], "fallback"),
    "第一段\n第二段",
  );
  const long = buildPreviewText(["字".repeat(300)], "fallback");
  assert.equal(long.length, 220);
  assert.ok(long.endsWith("..."));
});

test("active 取与视口顶部相交且最近的 query", () => {
  const positions = [
    { rowId: 1, start: 0, end: 40 },
    { rowId: 2, start: 200, end: 240 },
    { rowId: 3, start: 500, end: 540 },
  ];
  assert.equal(resolveActiveQueryRowId(positions, 0, 300), 1);
  assert.equal(resolveActiveQueryRowId(positions, 180, 300), 2);
  // 视口起点落在两个 query 之间：取上方最近的一条。
  assert.equal(resolveActiveQueryRowId(positions, 300, 100), 2);
});

test("没有相交项时先看上方，再退到下方", () => {
  const positions = [
    { rowId: 1, start: 0, end: 40 },
    { rowId: 3, start: 900, end: 940 },
  ];
  assert.equal(resolveActiveQueryRowId(positions, 300, 100), 1);
  assert.equal(resolveActiveQueryRowId(positions, 2000, 100), 3);
  assert.equal(resolveActiveQueryRowId([], 0, 100), undefined);
});
