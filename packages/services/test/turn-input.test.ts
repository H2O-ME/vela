import assert from "node:assert/strict";
import { test } from "node:test";
import type { WireConversationRow } from "@vela/shared";
import { hydrateChatHistory } from "../src/session-turn-input.js";

async function toChatHistory(rows: WireConversationRow[]) {
  return (await hydrateChatHistory(rows)).messages;
}

/**
 * 历史水合（ZCode provider-visible 规则）：
 * 工具调用与结果必须按序重建，且每个 tool-call 都要有配对结果。
 */

let rowId = 0;
function row(input: Record<string, unknown>): WireConversationRow {
  rowId += 1;
  return {
    rowId,
    turnId: "t1",
    createdAt: rowId,
    ...input,
  } as WireConversationRow;
}

function user(text: string) {
  return row({ kind: "userInput", text });
}

function assistant(text: string) {
  return row({ kind: "assistantText", text, state: "complete" });
}

function toolCall(input: {
  id: string;
  name?: string;
  status: string;
  output?: string;
  error?: { code: string; message: string };
}) {
  return row({
    kind: "toolCall",
    toolCallId: input.id,
    toolName: input.name ?? "Read",
    inputText: '{"file_path":"a.ts"}',
    input: { file_path: "a.ts" },
    status: input.status,
    ...(input.output !== undefined ? { output: { text: input.output } } : {}),
    ...(input.error !== undefined ? { error: input.error } : {}),
  });
}

test("纯文本对话按 user/assistant 顺序重建", async () => {
  const history = await toChatHistory([
    user("hi"),
    assistant("hello"),
    user("again"),
  ]);
  assert.deepEqual(history, [
    { role: "user", content: "hi" },
    { role: "assistant", content: [{ type: "text", text: "hello" }] },
    { role: "user", content: "again" },
  ]);
});

test("工具调用、结果与后续正文按 provider 顺序重建", async () => {
  const history = await toChatHistory([
    user("read a.ts"),
    assistant("Let me read it."),
    toolCall({ id: "call_1", status: "success", output: "file content" }),
    assistant("Done."),
  ]);

  assert.equal(history.length, 4);
  assert.equal(history[0]!.role, "user");
  assert.deepEqual(history[1], {
    role: "assistant",
    content: [
      { type: "text", text: "Let me read it." },
      {
        type: "toolCall",
        toolCallId: "call_1",
        toolName: "Read",
        inputText: '{"file_path":"a.ts"}',
      },
    ],
  });
  assert.deepEqual(history[2], {
    role: "tool",
    toolCallId: "call_1",
    toolName: "Read",
    content: "file content",
  });
  // 工具结果之后出现的正文必须另起一条 assistant 消息。
  assert.deepEqual(history[3], {
    role: "assistant",
    content: [{ type: "text", text: "Done." }],
  });
});

test("未完成的工具调用补一条失败结果，避免 dangling tool-call", async () => {
  const history = await toChatHistory([
    user("run"),
    toolCall({ id: "call_running", name: "Bash", status: "running" }),
  ]);
  const result = history.find((message) => message.role === "tool");
  assert.ok(result);
  assert.equal(result.isError, true);
  assert.equal(result.content, "The tool call did not complete.");
});

test("旧压缩记录按所属轮次恢复用户原文和成对的工具结果", async () => {
  const messages = await toChatHistory([
    row({ kind: "userInput", text: "old", turnId: "old" }),
    user("recent"),
    toolCall({ id: "read", status: "success", output: "file contents" }),
    row({ kind: "timelineMarker", marker: { type: "compact", status: "success", summary: "earlier" } }),
    row({ kind: "userInput", text: "next", turnId: "next" }),
  ]);
  assert.deepEqual(messages.map((message) => message.role), ["user", "user", "assistant", "tool", "user"]);
  assert.match(String(messages[0]?.content), /earlier/);
  assert.equal(messages[1]?.content, "recent");
  assert.equal(messages[3]?.toolCallId, "read");
  assert.equal(messages[3]?.content, "file contents");
});

test("失败与取消的工具结果带 isError", async () => {
  const history = await toChatHistory([
    user("run"),
    toolCall({
      id: "call_error",
      status: "error",
      error: { code: "execution_failed", message: "boom" },
    }),
    toolCall({ id: "call_cancelled", name: "Bash", status: "cancelled" }),
  ]);
  const results = history.filter((message) => message.role === "tool");
  assert.equal(results.length, 2);
  assert.equal(results[0]!.isError, true);
  assert.equal(results[0]!.content, "boom");
  assert.equal(results[1]!.isError, true);
  assert.equal(results[1]!.content, "Cancelled");
});

test("reasoning 与空正文不进历史", async () => {
  const history = await toChatHistory([
    user("think"),
    row({ kind: "reasoning", text: "hidden chain", state: "complete" }),
    assistant("   "),
    row({
      kind: "timelineMarker",
      marker: { type: "compact", status: "success" },
    }),
  ]);
  assert.deepEqual(history, [{ role: "user", content: "think" }]);
});

test("systemReminder 进模型历史并包 <system-reminder>，且独立成条", async () => {
  const history = await toChatHistory([
    user("开始"),
    assistant("好的"),
    row({
      kind: "systemReminder",
      source: "skills_listing",
      text: "The following skills are available for use with the Skill tool:\n\n- a: A (file: /s/a/SKILL.md)",
      skillsListingDelta: { names: ["a"], fingerprints: ["f1"] },
    }),
    user("继续"),
  ]);
  // 提醒必须是独立 user 消息：夹在 assistant 之后时不能并进同一条 assistant。
  assert.deepEqual(
    history.map((message) => message.role),
    ["user", "assistant", "user", "user"],
  );
  assert.equal(
    history[2]!.content,
    [
      "<system-reminder>",
      "The following skills are available for use with the Skill tool:",
      "",
      "- a: A (file: /s/a/SKILL.md)",
      "</system-reminder>",
    ].join("\n"),
  );
});

test("空白 systemReminder 不进历史", async () => {
  const history = await toChatHistory([
    user("x"),
    row({ kind: "systemReminder", source: "skills_listing", text: "   " }),
  ]);
  assert.deepEqual(history, [{ role: "user", content: "x" }]);
});
