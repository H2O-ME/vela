import assert from "node:assert/strict";
import { test } from "node:test";
import type { PermissionRequest } from "@vela/agent-core";
import { buildPermissionOptions } from "../src/session-permission-options.js";

/**
 * 审批选项的规则粒度（ZCode PermissionDialog 下发 request.options 的宿主化）。
 *
 * 重点钉住一条安全边界：WebFetch 拿不到域名主体时**不得**提供
 * 「本会话始终允许」——否则规则会退化成整工具放行，整个会话任意域名
 * 都不再弹审批。
 */

function webFetchRequest(url: string): PermissionRequest {
  return {
    toolName: "WebFetch",
    input: { url },
  } as PermissionRequest;
}

test("WebFetch 合法 URL：会话允许带 domain:host 规则", () => {
  const options = buildPermissionOptions(webFetchRequest("https://example.com/a"));
  const allowSession = options.find((option) => option.optionId === "allowSession");
  assert.ok(allowSession);
  assert.deepEqual(allowSession?.permissionUpdates?.[0]?.rules, [
    { toolName: "WebFetch", ruleContent: "domain:example.com" },
  ]);
});

test("WebFetch 合法 URL 的端口与尾点不影响域名主体", () => {
  const options = buildPermissionOptions(
    webFetchRequest("https://Example.COM.:8443/a"),
  );
  const allowSession = options.find((option) => option.optionId === "allowSession");
  assert.equal(
    allowSession?.permissionUpdates?.[0]?.rules[0]?.ruleContent,
    "domain:example.com",
  );
});

test("WebFetch 非法 URL：不下发会话允许，避免退化成整工具放行", () => {
  // 模型常传无 scheme 的字符串（如 `example.com`），new URL 会抛错。
  // ZCode 此时生成的是「永不匹配」的原始字符串规则；Vela 更安全地直接
  // 不提供这个选项——用户只剩「允许一次 / 拒绝」。
  for (const url of ["example.com", "not a url", "", "   "]) {
    const options = buildPermissionOptions(webFetchRequest(url));
    assert.deepEqual(
      options.map((option) => option.optionId),
      ["allow", "deny"],
      url,
    );
  }
});

test("非 WebFetch 工具仍按输入粒度给会话允许", () => {
  const bash = buildPermissionOptions({
    toolName: "Bash",
    input: { command: "npm run build" },
  } as PermissionRequest);
  const allowSession = bash.find((option) => option.optionId === "allowSession");
  assert.deepEqual(allowSession?.permissionUpdates?.[0]?.rules, [
    { toolName: "Bash", ruleContent: "npm" },
  ]);

  // 无可识别键的工具：整工具授权（ZCode 同语义）。
  const other = buildPermissionOptions({
    toolName: "TodoWrite",
    input: { todos: [] },
  } as PermissionRequest);
  const otherSession = other.find((option) => option.optionId === "allowSession");
  assert.deepEqual(otherSession?.permissionUpdates?.[0]?.rules, [
    { toolName: "TodoWrite" },
  ]);
});
