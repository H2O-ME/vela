import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDatabase } from "@vela/db";
import type { ChatMessage, MicrocompactPolicyConfig } from "@vela/agent-core";
import { SessionRepository } from "../src/session-repository.js";
import { SessionCompactor } from "../src/session-compactor.js";
import {
  estimateMessageTokens,
  extractCompactSummary,
  resolveCompactThreshold,
  shouldCompact,
  splitHistoryForCompact,
} from "../src/session-compaction.js";

const dir = mkdtempSync(join(tmpdir(), "vela-compaction-"));
process.on("exit", () => {
  rmSync(dir, { recursive: true, force: true });
});

/**
 * 上下文压缩纯函数（照 ZCode policy.ts / manual.ts 的语义）：
 * 有效窗口扣输出预留与安全缓冲；token 估算按 3 字符 ≈ 1 token。
 */

test("阈值 = 窗口 - 输出预留 - 安全缓冲（ZCode preflight-v1）", () => {
  // 21k 下限：200k 与 100k 窗口的 reserve 都取 21k（8% 比例不足下限）。
  assert.equal(resolveCompactThreshold(200_000), 166_000);
  assert.equal(resolveCompactThreshold(100_000), 66_000);
  assert.equal(resolveCompactThreshold(40_000), 6_000);
  // maxOutputTokens 作为上限：小于 21k 时按它预留。
  assert.equal(resolveCompactThreshold(200_000, 8_000), 179_000);
  // 大窗口 8% 超过 21k，但缺省 32k 仍是上限（与 ZCode 一致）。
  assert.equal(resolveCompactThreshold(1_000_000), 955_000);
  assert.equal(resolveCompactThreshold(1_000_000, 128_000), 907_000);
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

test("microcompact 策略门控与阈值推导（ZCode resolveLocalMicrocompactConfig 同职责）", async () => {
  const database = await openDatabase(join(dir, "mc.sqlite"));
  try {
    const sessions = new SessionRepository(database.db, database.sqlite);
    // microcompactTurnInput 不触碰 frames（投影与广播都归 runtime），
    // 这里用 null 占位以避免为纯策略测试搭整条快照输入。
    const compactor = (
      policy: MicrocompactPolicyConfig | undefined,
      contextWindow: number | null,
    ) =>
      new SessionCompactor(
        sessions,
        null as unknown as ConstructorParameters<typeof SessionCompactor>[1],
        () => {
          throw new Error("not used");
        },
        undefined,
        () => contextWindow,
        undefined,
        policy,
      );

    const model = { providerId: "p", modelId: "m" };

    // 未配置 / enabled !== true：关闭（ZCode 默认关闭同语义）。
    assert.deepEqual(
      compactor(undefined, null).microcompactTurnInput(model, "s1"),
      {},
    );
    assert.deepEqual(
      compactor({ enabled: false }, null).microcompactTurnInput(model, "s1"),
      {},
    );

    // enabled: true 且未给阈值：按模型上下文窗口推导（200k → 166k → 149.4k）。
    const derived = compactor({ enabled: true }, 200_000).microcompactTurnInput(
      model,
      "s1",
    );
    assert.equal(derived.microcompact?.enabled, true);
    assert.equal(derived.microcompact?.thresholdTokens, 149_400);

    // 显式阈值优先；窗口缺失时走 COMPACT_DEFAULTS.contextWindow。
    const explicit = compactor(
      { enabled: true, thresholdTokens: 500 },
      null,
    ).microcompactTurnInput(model, "s1");
    assert.equal(explicit.microcompact?.thresholdTokens, 500);

    // 空闲触发基准：turn 收尾时间随 recordTurnCompleted 记录、随 forget 清除。
    const withTime = compactor({ enabled: true }, null);
    withTime.recordTurnCompleted("s1");
    const first = withTime.microcompactTurnInput(model, "s1");
    assert.ok(typeof first.lastAssistantCompletedAtMs === "number");
    withTime.forget("s1");
    assert.equal(
      withTime.microcompactTurnInput(model, "s1").lastAssistantCompletedAtMs,
      undefined,
    );
  } finally {
    database.close();
  }
});
