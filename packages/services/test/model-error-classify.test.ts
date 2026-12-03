import assert from "node:assert/strict";
import { test } from "node:test";
import { OutputTokenLimitError } from "@vela/agent-core";
import { classifyModelError } from "../src/model-error-classify.js";

/**
 * Provider 错误分类（照 ZCode `model-errors.ts` 的标记集）：
 * 窗口超限 / 内容过滤 / 输出上限 / 一般请求错误，沿 cause 链查找标记。
 */

test("输出上限终态有独立 fault 码且可恢复", () => {
  const classified = classifyModelError(new OutputTokenLimitError());
  assert.equal(classified.code, "fault.outputLimit");
  assert.equal(classified.recoverable, true);
  assert.equal(
    classified.message,
    "The model's response exceeded the output token maximum.",
  );
});

test("窗口超限按 cause 链识别", () => {
  const error = new Error("request failed", {
    cause: new Error("This model's maximum context length is 131072 tokens"),
  });
  const classified = classifyModelError(error);
  assert.equal(classified.code, "fault.contextExceeded");
  assert.equal(classified.recoverable, true);
  assert.equal(classified.message, "request failed");
});

test("内容过滤不可恢复", () => {
  const classified = classifyModelError(
    new Error('400 {"error":{"code":"content_filter"}}'),
  );
  assert.equal(classified.code, "fault.contentFilter");
  assert.equal(classified.recoverable, false);
});

test("一般请求错误默认可恢复", () => {
  const classified = classifyModelError(
    new Error("connect ECONNREFUSED 127.0.0.1:443"),
  );
  assert.equal(classified.code, "fault.providerRequest");
  assert.equal(classified.recoverable, true);
});

test("非 Error 抛出值也能分类", () => {
  const classified = classifyModelError(
    "prompt is too long: 300000 tokens > 200000",
  );
  assert.equal(classified.code, "fault.contextExceeded");
});
test("provider errors redact the configured credential from the displayed summary and nested detail", () => {
  const key = "fixture-credential";
  const error = new Error("Auth failed: " + key, { cause: new Error("rejected " + key) });
  const result = classifyModelError(error, key);
  assert.equal(result.message, "Auth failed: [redacted]");
  assert.equal(result.detail, "rejected [redacted]");
});
