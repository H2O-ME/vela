import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatMessage } from "@vela/agent-core";
import {
  estimateMessageTokens,
  extractCompactSummary,
  resolveCompactThreshold,
  shouldCompact,
  splitHistoryForCompact,
} from "../src/session-compaction.js";

/**
 * 上下文压缩纯函数（照 ZCode policy.ts / manual.ts 的语义）：
 * 有效窗口扣输出预留与安全缓冲；token 估算按 3 字符 ≈ 1 token。
 */

test("阈值 = 窗口 - 输出预留 - 安全缓冲", () => {
  assert.equal(resolveCompactThreshold(200_000), 155_000);
  assert.equal(resolveCompactThreshold(40_000), 0);
  assert.equal(resolveCompactThreshold(100_000), 55_000);
});

test("token 估算覆盖文本、tool-call 参数与图片", () => {
  const messages: ChatMessage[] = [
    { role: "user", content: "x".repeat(300) },
    {
      role: "assistant",
      content: [
        { type: "text", text: "y".repeat(300) },
        {
          type: "toolCall",
          toolCallId: "c1",
          toolName: "Read",
          inputText: "z".repeat(300),
        },
        { type: "image", mediaType: "image/png", dataBase64: "" },
      ],
    },
  ];
  // 900 字符 + 工具名长度 / 3，向上取整 302；图片固定 4000。
  assert.equal(estimateMessageTokens(messages), 4_302);
});

test("不足两轮用户消息或连续失败达到上限时不压缩", () => {
  const oneUser: ChatMessage[] = [{ role: "user", content: "hi" }];
  assert.equal(
    shouldCompact({
      messages: oneUser,
      lastInputTokens: 999_999,
      consecutiveFailures: 0,
    }).compact,
    false,
  );

  const messages: ChatMessage[] = [
    { role: "user", content: "a" },
    { role: "assistant", content: "b" },
    { role: "user", content: "c" },
  ];
  assert.equal(
    shouldCompact({
      messages,
      lastInputTokens: 999_999,
      consecutiveFailures: 0,
    }).compact,
    true,
  );
  assert.equal(
    shouldCompact({
      messages,
      lastInputTokens: 999_999,
      consecutiveFailures: 3,
    }).compact,
    false,
  );
});

test("摘要解析：取 summary 段，缺失返回 null", () => {
  assert.equal(
    extractCompactSummary(
      "<analysis>hidden</analysis>\n<summary>\nhello\n</summary>",
    ),
    "hello",
  );
  assert.equal(extractCompactSummary("<analysis>only</analysis>"), null);
  assert.equal(extractCompactSummary("<summary>   </summary>"), null);
});

test("保留最后一轮 user 之后的消息，其余进入摘要", () => {
  const messages: ChatMessage[] = [
    { role: "user", content: "u1" },
    { role: "assistant", content: "a1" },
    { role: "user", content: "u2" },
    {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          toolCallId: "c1",
          toolName: "Read",
          inputText: "{}",
        },
      ],
    },
    { role: "tool", content: "result", toolCallId: "c1", toolName: "Read" },
  ];
  const { summarized, preserved } = splitHistoryForCompact(messages);
  assert.equal(summarized.length, 2);
  assert.equal(preserved.length, 3);
  assert.equal(preserved[0]?.role, "user");
});
