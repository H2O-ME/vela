import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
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

const fixture = fileURLToPath(
  new URL("./fixtures/echo-mcp-server.mjs", import.meta.url),
);

function createAdapter(): McpAdapter {
  return new McpAdapter({
    env: { ...process.env, VELA_TEST_SECRET: "must-not-leak" },
  });
}

test("a disconnected tool call is not replayed and the next request reconnects", async () => {
  let calls = 0;
  const adapter = new McpAdapter({
    env: process.env,
    createClient: () => {
      const client = new Client({ name: "test", version: "1" });
      const send = client.callTool.bind(client);
      client.callTool = (...args) => {
        if (++calls === 1) return Promise.reject(new Error("Not connected"));
        return send(...args);
      };
      return client;
    },
  });
  const request = { serverName: "echo", toolName: "echo", arguments: { text: "once" } };
  try {
    await adapter.connectServer("echo", { type: "stdio", command: process.execPath, args: [fixture] });
    await assert.rejects(adapter.callTool(request), /Not connected/);
    assert.equal(calls, 1);
    assert.deepEqual(adapter.status().echo, {
      kind: "failed",
      toolCount: 0,
      error: "Not connected",
      failureKind: "unexpected_disconnect",
    });
    assert.equal((await adapter.callTool(request)).content, "once");
  } finally {
    await adapter.close();
  }
});

test("connects over stdio, lists tools, and calls them", async () => {
  const adapter = createAdapter();
  try {
    const status = await adapter.connectServer("echo", {
      type: "stdio",
      command: process.execPath,
      args: [fixture],
    });
    assert.equal(status.kind, "connected");
    assert.equal(status.toolCount, 4);

    const tools = adapter.listTools();
    assert.deepEqual(tools.map((tool) => tool.name).sort(), [
      "mcp__echo__echo",
      "mcp__echo__env",
      "mcp__echo__fail",
      "mcp__echo__refresh",
    ]);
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

test("connection diagnostics and logs redact credentials echoed by a remote transport", async () => {
  const fakeToken = "fixture-mcp-token";
  const logs: unknown[] = [];
  const adapter = new McpAdapter({
    env: {},
    logger: { info() {}, warn: (_message, data) => logs.push(data) },
    createClient: () => {
      const client = new Client({ name: "test", version: "1" });
      client.connect = async () => { throw new Error("Access denied for " + fakeToken); };
      return client;
    },
  });
  try {
    const status = await adapter.connectServer("example", {
      type: "http", url: "https://example.test/mcp", headers: { Authorization: "Bearer " + fakeToken },
    });
    assert.equal(status.kind, "failed");
    assert.match(JSON.stringify([status, logs]), /Access denied for \[redacted\]/);
    assert.ok(!JSON.stringify([status, logs]).includes(fakeToken));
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
    assert.equal(adapter.listTools().length, 4);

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

test("refresh cannot reconnect a server removed while its ping was pending", async () => {
  let connections = 0;
  const pendingPing = Promise.withResolvers<never>();
  const adapter = new McpAdapter({
    env: process.env,
    createClient: () => {
      connections++;
      const client = new Client({ name: "test", version: "1" });
      client.ping = () => pendingPing.promise;
      return client;
    },
  });
  const config = { type: "stdio" as const, command: process.execPath, args: [fixture] };
  try {
    await adapter.connectServer("echo", config);
    const refresh = adapter.revalidateServer("echo", config);
    await adapter.connectConfiguredServers({});
    pendingPing.reject(new Error("transport closed"));
    assert.equal((await refresh).kind, "disconnected");
    assert.deepEqual(adapter.status(), {});
    assert.equal(connections, 1);
  } finally {
    await adapter.close();
  }
});

test("tools/list_changed updates the snapshot and bumps the revision", async () => {
  const adapter = createAdapter();
  try {
    await adapter.connectServer("echo", {
      type: "stdio",
      command: process.execPath,
      args: [fixture],
    });
    const initialRevision = adapter.toolListRevision();
    assert.ok(initialRevision > 0, "连接成功即递增 revision");

    // refresh 工具在服务器侧注册 extra 并广播 notifications/tools/list_changed。
    await adapter.callTool({
      serverName: "echo",
      toolName: "refresh",
      arguments: {},
    });

    // SDK 的 autoRefresh + 300ms debounce 异步落快照；轮询等待 revision 变化。
    const deadline = Date.now() + 5000;
    let refreshed = false;
    while (Date.now() < deadline) {
      if (adapter.toolListRevision() > initialRevision) {
        refreshed = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(refreshed, true, "list_changed 后 revision 必须递增");

    const names = adapter
      .listTools()
      .map((tool) => tool.name)
      .sort();
    assert.ok(
      names.includes("mcp__echo__extra"),
      "快照替换后 listTools 必须包含新工具",
    );
  } finally {
    await adapter.close();
  }
});
