import assert from "node:assert/strict";
import { test } from "node:test";
import { checkEndpointUrl } from "../src/endpoint-url.js";
import {
  mcpHttpServerConfigSchema,
  mcpSseServerConfigSchema,
} from "../src/mcp.js";
import { providerUpsertInputSchema } from "../src/domain/model.js";

/**
 * 用户配置的 endpoint 校验（Provider baseUrl / MCP url）。
 *
 * 策略与 WebFetch 的 SSRF 规则不同：环回与私网**必须**放行（Ollama、
 * LM Studio、本地 MCP 服务器都是一等场景），只拒绝非 http(s) 与内嵌凭据。
 * 这里把两个方向的边界都钉住，避免以后有人"顺手"把 WebFetch 那套搬过来。
 */

test("checkEndpointUrl：接受 http/https，含环回与私网", () => {
  for (const value of [
    "https://api.example.com/v1",
    "http://api.example.com",
    "http://localhost:11434/v1",
    "http://127.0.0.1:1234/v1",
    "http://10.0.0.5:8000",
    "http://192.168.1.20:8080/v1",
    "https://[::1]:8443",
  ]) {
    assert.equal(checkEndpointUrl(value).ok, true, value);
  }
});

test("checkEndpointUrl：拒绝非 http(s) 协议", () => {
  for (const value of [
    "file:///etc/passwd",
    "ftp://example.com/x",
    "data:text/plain,hi",
    "javascript:alert(1)",
  ]) {
    const result = checkEndpointUrl(value);
    assert.equal(result.ok, false, value);
    assert.equal(result.error, "unsupported_protocol", value);
  }
});

test("checkEndpointUrl：拒绝内嵌凭据与空值/畸形串", () => {
  assert.equal(checkEndpointUrl("https://user:pw@api.example.com").error, "credentials");
  assert.equal(checkEndpointUrl("https://user@api.example.com").error, "credentials");
  assert.equal(checkEndpointUrl("   ").error, "empty");
  assert.equal(checkEndpointUrl("not a url").error, "invalid");
});

test("providerUpsertInputSchema：baseUrl 走同一条校验，空值/null 允许", () => {
  const base = { name: "Ollama", kind: "openai-compatible" as const };

  assert.equal(
    providerUpsertInputSchema.safeParse({ ...base, baseUrl: null }).success,
    true,
  );
  assert.equal(
    providerUpsertInputSchema.safeParse({ ...base, baseUrl: "" }).success,
    true,
  );
  // 本地推理服务必须能通过。
  assert.equal(
    providerUpsertInputSchema.safeParse({
      ...base,
      baseUrl: "http://localhost:11434/v1",
    }).success,
    true,
  );
  const rejected = providerUpsertInputSchema.safeParse({
    ...base,
    baseUrl: "ftp://example.com",
  });
  assert.equal(rejected.success, false);
  const withCreds = providerUpsertInputSchema.safeParse({
    ...base,
    baseUrl: "https://user:pw@example.com",
  });
  assert.equal(withCreds.success, false);
});

test("MCP http/sse 配置：url 只允许 http(s) 且不得内嵌凭据", () => {
  assert.equal(
    mcpHttpServerConfigSchema.safeParse({
      type: "http",
      url: "http://localhost:3000/mcp",
    }).success,
    true,
  );
  assert.equal(
    mcpSseServerConfigSchema.safeParse({
      type: "sse",
      url: "https://mcp.example.com/sse",
    }).success,
    true,
  );
  assert.equal(
    mcpHttpServerConfigSchema.safeParse({
      type: "http",
      url: "file:///tmp/mcp.sock",
    }).success,
    false,
  );
  assert.equal(
    mcpSseServerConfigSchema.safeParse({
      type: "sse",
      url: "https://token@mcp.example.com/sse",
    }).success,
    false,
  );
  // stdio 不受影响：没有 url 字段。
  assert.equal(
    mcpHttpServerConfigSchema.safeParse({ type: "http", url: "" }).success,
    false,
  );
});
