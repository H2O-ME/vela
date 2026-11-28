import assert from "node:assert/strict";
import test from "node:test";
import { toErrorObject } from "../src/peer.js";

/**
 * 错误载荷白名单（照 ZCode `channelServer.ts` 的 `passthroughKeys`）。
 *
 * 回归的是"只回传 {code,message}"的旧行为：界面因此无法按 `retryable` /
 * `retryAfterMs` 决定重试，也无法把 `traceId` 带进反馈。
 */
test("toErrorObject keeps ZCode passthrough fields in data", () => {
  const error = Object.assign(new Error("session.busy"), {
    code: "session.busy",
    retryable: true,
    retryAfterMs: 1500,
    traceId: "trace-1",
  });

  const payload = toErrorObject(error);
  assert.equal(payload.message, "session.busy");
  const data = payload.data as Record<string, unknown>;
  assert.equal(data.code, "session.busy");
  assert.equal(data.retryable, true);
  assert.equal(data.retryAfterMs, 1500);
  assert.equal(data.traceId, "trace-1");
  assert.equal(data.name, "Error");
  assert.ok(Array.isArray(data.stack), "stack is sent as line array (ZCode 同形)");
  // 非白名单字段不外泄。
  assert.equal("message" in data, false);
});
