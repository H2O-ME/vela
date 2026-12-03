import assert from "node:assert/strict";
import { test } from "node:test";
import { buildConfig, draftFromServer, emptyDraft } from "../src/components/settings/mcpForm.js";

/**
 * MCP 表单 timeoutMs 往返（照 ZCode `mcpSettingsShared`）：
 * 留空省略、正整数写入、非法值报错而不是静默吞掉。
 */
test("timeoutMs 留空省略，正整数写入 config", () => {
  const draft = { ...emptyDraft(), command: "node", timeoutMsText: "" };
  assert.equal("timeoutMs" in buildConfig(draft), false);

  const withTimeout = { ...draft, timeoutMsText: " 45000 " };
  assert.equal(buildConfig(withTimeout).timeoutMs, 45000);
});

test("timeoutMs 非法值抛错，不静默丢弃", () => {
  for (const bad of ["0", "-1", "abc", "1.5"]) {
    assert.throws(
      () => buildConfig({ ...emptyDraft(), command: "node", timeoutMsText: bad }),
      /正整数/,
    );
  }
});

test("draftFromServer 回填 timeoutMs，sse 也保留不丢", () => {
  const draft = draftFromServer("remote", {
    type: "sse",
    url: "https://example.com/sse",
    timeoutMs: 12000,
  });
  assert.equal(draft.timeoutMsText, "12000");
  assert.equal(buildConfig(draft).timeoutMs, 12000);
});
