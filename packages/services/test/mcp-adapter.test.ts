import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { McpAdapter } from "../src/mcp-adapter.js";

/**
 * MCP 适配器的真实 stdio 端到端测试。
 *
 * 与 `agent-core/test/mcp-bridge.test.ts` 的分工：
 * - 那边用假端口验证**桥接契约**（命名、授权、路由）；
 * - 这边真的拉起一个子进程，验证 SDK 客户端、握手、工具列表、调用、
 *   错误透传与环境变量白名单。
 *
 * 只测 stdio：http/sse 需要额外拉起 HTTP 服务器，属于另一层；
 * 三种 transport 的归一化逻辑共用同一份 `normalizeToolCallResult` 与
 * `normalizeToolDescriptor`，stdio 通了就证明归一化正确。
 */

const fixture = fileURLToPath(new URL("./fixtures/echo-mcp-server.mjs", import.meta.url));

function createAdapter(): McpAdapter {
  return new McpAdapter({
    env: { ...process.env, VELA_TEST_SECRET: "must-not-leak" },
  });
}

test("connects over stdio, lists tools, and calls them", async () => {
  const adapter = createAdapter();
  try {
    const status = await adapter.connectServer("echo", {
      type: "stdio",
      command: process.execPath,
      args: [fixture],
    });
    assert.equal(status.kind, "connected");
    assert.equal(status.toolCount, 3);

    const tools = adapter.listTools();
    assert.deepEqual(
      tools.map((tool) => tool.name).sort(),
      ["mcp__echo__echo", "mcp__echo__env", "mcp__echo__fail"],
    );
    const echo = tools.find((tool) => tool.toolName === "echo");
    // 注解只影响风险分级，不影响授权；这里先确认归一化保留了它。
    assert.equal(echo?.annotations?.readOnlyHint, true);

    const result = await adapter.callTool({
      serverName: "echo",
      toolName: "echo",
      arguments: { text: "hello" },
    });
    assert.deepEqual(result, { content: "hello", isError: false });

    // MCP 自己的 isError 必须原样保留，由上层决定展示方式。
    const failed = await adapter.callTool({
      serverName: "echo",
      toolName: "fail",
      arguments: {},
    });
    assert.deepEqual(failed, { content: "boom", isError: true });
  } finally {
    await adapter.close();
  }
});

test("stdio child process only sees the env whitelist", async () => {
  const adapter = createAdapter();
  try {
    await adapter.connectServer("echo", {
      type: "stdio",
      command: process.execPath,
      args: [fixture],
    });

    const result = await adapter.callTool({
      serverName: "echo",
      toolName: "env",
      arguments: {},
    });
    // 父进程里的 VELA_TEST_SECRET 不得进入 MCP 子进程。
    assert.equal(result.content, "absent");
  } finally {
    await adapter.close();
  }
});

test("reconnecting with a removed config drops the server and its tools", async () => {
  const adapter = createAdapter();
  try {
    await adapter.connectServer("echo", {
      type: "stdio",
      command: process.execPath,
      args: [fixture],
    });
    assert.equal(adapter.listTools().length, 3);

    const snapshot = await adapter.connectConfiguredServers({});
    assert.deepEqual(snapshot.statuses, {});
    assert.deepEqual(snapshot.tools, []);
    // 配置删除后不能留下仍在运行的子进程：状态里也不应再有该服务器。
    assert.deepEqual(adapter.status(), {});
  } finally {
    await adapter.close();
  }
});

test("ping detects a live connection", async () => {
  const adapter = createAdapter();
  try {
    await adapter.connectServer("echo", {
      type: "stdio",
      command: process.execPath,
      args: [fixture],
    });
    assert.equal(await adapter.pingServer("echo"), true);
  } finally {
    await adapter.close();
  }
});
