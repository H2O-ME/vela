import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyReasoningLevelToBody,
  toReasoningApiKind,
} from "../src/reasoningMap.js";

/**
 * 推理档位 → 请求 body 字段映射（照 ZCode `zcode-builtin.json` 的三条
 * apiTypeMatch 通配 map 规则）。把这些规则固化成单元测试，避免改 SDK
 * 接口时静默丢掉推理字段。
 */
test("openai-chat-completions：普通档位同时写四个字段（照 ZCode 默认 map）", () => {
  const result = applyReasoningLevelToBody(
    { model: "gpt-5", messages: [] },
    "openai-chat-completions",
    "high",
  );
  assert.equal(result.thinking && (result.thinking as { type: string }).type, "enabled");
  assert.equal(result.enable_thinking, true);
  assert.equal(result.reasoning_effort, "high");
  assert.deepEqual(result.reasoning, { effort: "high" });
  assert.equal(result.model, "gpt-5");
});

test("openai-chat-completions：disabled/none 关闭思考且 effort=none", () => {
  for (const level of ["disabled", "none"]) {
    const result = applyReasoningLevelToBody({}, "openai-chat-completions", level);
    assert.equal((result.thinking as { type: string }).type, "disabled");
    assert.equal(result.enable_thinking, false);
    assert.equal(result.reasoning_effort, "none");
    assert.deepEqual(result.reasoning, { effort: "none" });
  }
});

test("openai-chat-completions：enabled 别名映射成 high", () => {
  const result = applyReasoningLevelToBody({}, "openai-chat-completions", "enabled");
  assert.equal(result.reasoning_effort, "high");
  assert.deepEqual(result.reasoning, { effort: "high" });
});

test("openai-responses：只写 reasoning.effort", () => {
  const result = applyReasoningLevelToBody({}, "openai-responses", "xhigh");
  assert.deepEqual(result, { reasoning: { effort: "xhigh" } });
  assert.equal("reasoning_effort" in result, false);
});

test("anthropic-messages：disabled → thinking.disabled", () => {
  const result = applyReasoningLevelToBody({}, "anthropic-messages", "disabled");
  assert.deepEqual(result, { thinking: { type: "disabled" } });
});

test("anthropic-messages：其余档位 → adaptive + output_config.effort", () => {
  const result = applyReasoningLevelToBody({}, "anthropic-messages", "high");
  assert.deepEqual(result.thinking, { type: "adaptive" });
  assert.deepEqual(result.output_config, { effort: "high" });
});

test("anthropic-messages：保留已有 output_config 的其它字段", () => {
  const result = applyReasoningLevelToBody(
    { output_config: { other: 1 } },
    "anthropic-messages",
    "medium",
  );
  assert.deepEqual(result.output_config, { other: 1, effort: "medium" });
});

test("kind 归一化：anthropic → anthropic-messages，其它 → openai-chat-completions", () => {
  assert.equal(toReasoningApiKind("anthropic"), "anthropic-messages");
  assert.equal(toReasoningApiKind("openai-compatible"), "openai-chat-completions");
});
