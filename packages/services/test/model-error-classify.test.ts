import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyModelError } from "../src/model-error-classify.js";

/**
 * Provider 错误分类（照 ZCode `model-errors.ts` 的标记集）：
 * 窗口超限 / 内容过滤 / 一般请求错误，沿 cause 链查找标记。
 */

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
