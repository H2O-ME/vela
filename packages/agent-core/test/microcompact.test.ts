import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MICROCOMPACT_CLEARED_TOOL_RESULT_MESSAGE,
  buildDefaultMicrocompactThreshold,
  estimateMessageTokens,
  maybeMicrocompact,
} from "../src/microcompact.js";
import type { ChatMessage } from "../src/provider.js";

/**
 * 轮内 microcompact 纯函数（照 ZCode `core/src/compact/microcompact.ts` 的
 * LocalToolResultClear 策略）：触发判定、按 assistant 轮分组、保留最近 N 组、
 * 占位符替换与最小节省回退。
 */

function assistantWithToolCall(id: string, toolName = "Read"): ChatMessage {
  return {
    role: "assistant",
    content: [
      { type: "toolCall", toolCallId: id, toolName, inputText: '{"p":1}' },
    ],
  };
}

function toolResult(
  id: string,
  text: string,
  extra?: Partial<ChatMessage>,
): ChatMessage {
  return {
    role: "tool",
    content: text,
    toolCallId: id,
    toolName: "Read",
    ...extra,
  };
}

/** 造 n 组"assistant(toolCall) + tool(大结果)"，返回按组拼好的历史。 */
function groups(count: number, resultChars: number): ChatMessage[] {
  const messages: ChatMessage[] = [];
  for (let index = 0; index < count; index += 1) {
    messages.push(assistantWithToolCall("call_" + index));
    messages.push(toolResult("call_" + index, "r".repeat(resultChars)));
  }
  return messages;
}

const pressure: { enabled: true; thresholdTokens: number } = {
  enabled: true,
  thresholdTokens: 10,
};

test("阈值 = min(0.9×autoCompact, autoCompact−2000)，不为负", () => {
  // 155_000 × 0.9 = 139_500 < 153_000。
  assert.equal(buildDefaultMicrocompactThreshold(155_000), 139_500);
  // 3_000：0.9×3000=2700 > 3000−2000=1000，取小者。
  assert.equal(buildDefaultMicrocompactThreshold(3_000), 1_000);
  // 极小窗口：两者都是负值时必须夹到 0。
  assert.equal(buildDefaultMicrocompactThreshold(1_000), 0);
});

test("token 估算逐消息 ceil 后求和（ZCode 同形，不是整体 ceil）", () => {
  const messages: ChatMessage[] = [
    { role: "user", content: "a".repeat(4) }, // ceil(4/3) = 2
    { role: "user", content: "b".repeat(4) }, // ceil(4/3) = 2
  ];
  // 整体 ceil 会得到 ceil(8/3) = 3，逐消息求和是 4。
  assert.equal(estimateMessageTokens(messages), 4);
});

test("enabled !== true 时关闭（显式 false 与缺省策略都由配置层门控）", () => {
  const messages = groups(3, 2_000);
  const result = maybeMicrocompact({
    messages,
    config: { enabled: false, thresholdTokens: 10 },
  });
  assert.equal(result.decision.reason, "disabled");
  assert.equal(result.payload, undefined);
  assert.equal(result.messages[1]?.content, "r".repeat(2_000));
});

test("token 压力触发：清理最旧的组，保留最近 5 组", () => {
  const messages = groups(7, 2_000);
  const result = maybeMicrocompact({ messages, config: pressure });

  assert.equal(result.decision.reason, "applied");
  assert.equal(result.decision.trigger, "token_pressure");
  assert.deepEqual(result.payload?.clearedToolCallIds, ["call_0", "call_1"]);
  assert.deepEqual(result.payload?.keptToolCallIds, [
    "call_2",
    "call_3",
    "call_4",
    "call_5",
    "call_6",
  ]);
  // 被清理的整组（含 tool 结果）替换为占位符；保留组原样不动。
  assert.equal(
    result.messages[1]?.content,
    MICROCOMPACT_CLEARED_TOOL_RESULT_MESSAGE,
  );
  assert.equal(
    result.messages[3]?.content,
    MICROCOMPACT_CLEARED_TOOL_RESULT_MESSAGE,
  );
  assert.equal(result.messages[5]?.content, "r".repeat(2_000));
  assert.ok((result.payload?.tokensSaved ?? 0) > 0);
  assert.ok(
    (result.payload?.postMicrocompactTokenCount ?? 0) <
      (result.payload?.preMicrocompactTokenCount ?? 0),
  );
});

test("空闲 60 分钟触发（time_based），token 低于阈值也清理", () => {
  // 7 组才会超过默认的 keepRecentToolResults=5，空闲触发才有东西可清。
  const messages = groups(7, 2_000);
  const now = 1_000_000;
  const result = maybeMicrocompact({
    messages,
    config: { enabled: true, thresholdTokens: 1_000_000 },
    lastAssistantCompletedAtMs: now - 61 * 60_000,
    nowMs: now,
  });
  assert.equal(result.decision.reason, "applied");
  assert.equal(result.decision.trigger, "time_based");

  // 空闲不足 60 分钟且 token 低于阈值：不触发。
  const idle = maybeMicrocompact({
    messages,
    config: { enabled: true, thresholdTokens: 1_000_000 },
    lastAssistantCompletedAtMs: now - 59 * 60_000,
    nowMs: now,
  });
  assert.equal(idle.decision.reason, "not_triggered");
});

test("失败的工具结果默认受保护，clearErrorResults 才一并清理", () => {
  const messages: ChatMessage[] = [
    assistantWithToolCall("call_err"),
    toolResult("call_err", "e".repeat(2_000), { isError: true }),
    assistantWithToolCall("call_ok"),
    toolResult("call_ok", "r".repeat(2_000)),
  ];

  const guarded = maybeMicrocompact({
    messages,
    config: { ...pressure, keepRecentToolResults: 1 },
  });
  // 错误结果不进组 → 只有 call_ok 一组，保留它之后没有可清理的了。
  assert.equal(guarded.decision.reason, "nothing_to_clear");
  assert.equal(guarded.messages[1]?.content, "e".repeat(2_000));

  const cleared = maybeMicrocompact({
    messages,
    config: { ...pressure, keepRecentToolResults: 1, clearErrorResults: true },
  });
  // 错误结果进入候选后成为最旧的组被清理；call_ok 是保留组。
  assert.equal(cleared.decision.reason, "applied");
  assert.deepEqual(cleared.payload?.clearedToolCallIds, ["call_err"]);
  assert.deepEqual(cleared.payload?.keptToolCallIds, ["call_ok"]);
});

test("不可压缩工具的结果不进组", () => {
  const messages: ChatMessage[] = [
    {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          toolCallId: "call_t",
          toolName: "TodoWrite",
          inputText: "{}",
        },
      ],
    },
    {
      role: "tool",
      content: "r".repeat(2_000),
      toolCallId: "call_t",
      toolName: "TodoWrite",
    },
  ];
  const result = maybeMicrocompact({ messages, config: pressure });
  assert.equal(result.decision.reason, "no_candidates");
});

test("已是占位符的结果跳过（幂等，不会重复统计）", () => {
  const messages: ChatMessage[] = [
    assistantWithToolCall("call_c"),
    toolResult("call_c", MICROCOMPACT_CLEARED_TOOL_RESULT_MESSAGE),
  ];
  const result = maybeMicrocompact({ messages, config: pressure });
  assert.equal(result.decision.reason, "no_candidates");
});

test("节省低于 minTokenSavings 时整体回退，不改写任何消息", () => {
  const messages: ChatMessage[] = [
    assistantWithToolCall("call_small"),
    toolResult("call_small", "ok"),
    assistantWithToolCall("call_keep"),
    toolResult("call_keep", "fine"),
  ];
  const result = maybeMicrocompact({
    messages,
    config: { ...pressure, keepRecentToolResults: 1, minTokenSavings: 256 },
  });
  assert.equal(result.decision.reason, "below_min_savings");
  assert.equal(result.payload, undefined);
  // 回退后内容必须与输入完全一致。
  assert.deepEqual(result.messages, messages);
});

test("输入数组不被就地修改（返回克隆）", () => {
  const messages = groups(3, 2_000);
  const snapshot = structuredClone(messages);
  maybeMicrocompact({ messages, config: pressure });
  assert.deepEqual(messages, snapshot);
});

test("keepRecentToolResults 最少保留 1 组（0 视为 1）", () => {
  const messages = groups(3, 2_000);
  const result = maybeMicrocompact({
    messages,
    config: { ...pressure, keepRecentToolResults: 0 },
  });
  assert.deepEqual(result.payload?.keptToolCallIds, ["call_2"]);
  assert.deepEqual(result.payload?.clearedToolCallIds, ["call_0", "call_1"]);
});

test("assistant 无工具调用时不切断分组（组沿用之前的 assistant 轮）", () => {
  // ZCode 分组规则：只有带 toolCalls 的 assistant 开新组；中间夹一条
  // 纯文本 assistant 不影响归属。
  const messages: ChatMessage[] = [
    assistantWithToolCall("call_a"),
    { role: "assistant", content: "补一句说明" },
    toolResult("call_a", "r".repeat(2_000)),
    assistantWithToolCall("call_b"),
    toolResult("call_b", "r".repeat(2_000)),
  ];
  const result = maybeMicrocompact({
    messages,
    config: { ...pressure, keepRecentToolResults: 1 },
  });
  assert.equal(result.decision.reason, "applied");
  assert.deepEqual(result.payload?.clearedToolCallIds, ["call_a"]);
  assert.deepEqual(result.payload?.keptToolCallIds, ["call_b"]);
});
