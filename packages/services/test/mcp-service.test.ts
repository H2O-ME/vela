import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { McpServerConfig } from "@vela/shared";
import { McpServiceImpl } from "../src/mcp/impl.js";
import type { McpAdapter } from "../src/mcp-adapter.js";

/**
 * MCP 设置服务：配置文件是权威来源，保存后立即按新配置重连，
 * 列表同时返回配置与适配器状态。
 */

class FakeAdapter {
  statuses: Record<string, { kind: "connected"; toolCount: number }> = {};
  connected: Record<string, McpServerConfig>[] = [];
  revalidated: string[] = [];

  status() {
    return this.statuses;
  }

  async connectConfiguredServers(servers: Record<string, McpServerConfig>) {
    this.connected.push(servers);
    this.statuses = Object.fromEntries(
      Object.keys(servers).map((name) => [
        name,
        { kind: "connected" as const, toolCount: 2 },
      ]),
    );
    return { statuses: this.statuses, tools: [] };
  }

  async revalidateServer(name: string) {
    this.revalidated.push(name);
    this.statuses[name] = { kind: "connected", toolCount: 2 };
    return this.statuses[name];
  }
}

test("MCP 服务：保存写入 mcp.json 并返回连接状态", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vela-mcp-"));
  const configPath = join(dir, "mcp.json");
  const adapter = new FakeAdapter();
  const service = new McpServiceImpl(
    configPath,
    adapter as unknown as McpAdapter,
  );

  try {
    assert.deepEqual(await service.list(), { servers: [], error: null });

    const servers: Record<string, McpServerConfig> = {
      files: { type: "stdio", command: "npx", args: ["-y", "server-files"] },
    };
    const snapshot = await service.save({ servers });

    assert.equal(adapter.connected.length, 1);
    assert.deepEqual(snapshot.servers[0]?.status, {
      kind: "connected",
      toolCount: 2,
    });
    assert.match(readFileSync(configPath, "utf8"), /server-files/);

    const reloaded = await service.list();
    assert.equal(reloaded.servers[0]?.name, "files");
    assert.equal(reloaded.error, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("MCP 服务：坏 JSON 返回 error 而不是抛错", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vela-mcp-bad-"));
  const configPath = join(dir, "mcp.json");
  const adapter = new FakeAdapter();
  const service = new McpServiceImpl(
    configPath,
    adapter as unknown as McpAdapter,
  );
  try {
    // 直接写一份坏配置，list 必须把它变成可展示的 error。
    const { writeFileSync } = await import("node:fs");
    const invalid = "{ private-token-value";
    writeFileSync(configPath, invalid, "utf8");
    const snapshot = await service.list();
    assert.equal(snapshot.servers.length, 0);
    assert.ok(snapshot.error);
    assert.ok(!snapshot.error.includes("private-token-value"));
    await assert.rejects(service.save({ servers: {} }), /原文件已保留/);
    assert.equal(readFileSync(configPath, "utf8"), invalid);
    assert.equal(adapter.connected.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("MCP 服务：probe 走探活+重连（不是只 ping），且跳过已停用项", async () => {
  // 修复依据：ZCode `revalidateConnection` 的刷新语义是"先 ping，活则复用，
  // 死则 startConnection 重连"。旧实现只 ping 不重连，一次瞬时断连之后
  // 除了改配置再保存就没有恢复入口。
  const dir = mkdtempSync(join(tmpdir(), "vela-mcp-probe-"));
  const configPath = join(dir, "mcp.json");
  const adapter = new FakeAdapter();
  const service = new McpServiceImpl(
    configPath,
    adapter as unknown as McpAdapter,
  );
  try {
    const servers: Record<string, McpServerConfig> = {
      files: { type: "stdio", command: "npx", args: ["server-files"] },
      remote: { type: "http", url: "https://example.test/mcp" },
      off: { type: "stdio", command: "npx", enabled: false },
    };
    await service.save({ servers });
    adapter.revalidated = [];

    const snapshot = await service.probe();
    assert.deepEqual(adapter.revalidated.sort(), ["files", "remote"]);
    assert.equal(snapshot.servers.length, 3);
    // 已停用项保留在列表里（用户要能看到它被禁用），但不参与探活。
    const disabled = snapshot.servers.find((server) => server.name === "off");
    assert.equal(disabled?.config.enabled, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("MCP 服务：probe 里单条失败不影响其余服务器的状态返回", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vela-mcp-probe-err-"));
  const configPath = join(dir, "mcp.json");
  const adapter = new FakeAdapter();
  const service = new McpServiceImpl(
    configPath,
    adapter as unknown as McpAdapter,
  );
  try {
    await service.save({
      servers: {
        good: { type: "stdio", command: "npx", args: ["a"] },
        bad: { type: "stdio", command: "npx", args: ["b"] },
      },
    });
    const original = adapter.revalidateServer.bind(adapter);
    adapter.revalidateServer = async (name: string) => {
      if (name === "bad") throw new Error("boom");
      return original(name);
    };

    const snapshot = await service.probe();
    assert.equal(snapshot.servers.length, 2);
    assert.deepEqual(
      snapshot.servers.find((server) => server.name === "good")?.status,
      { kind: "connected", toolCount: 2 },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("MCP 服务：插件 MCP 合并连接，保存不写回 mcp.json，插件变更后重连", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vela-mcp-plugin-"));
  const configPath = join(dir, "mcp.json");
  const adapter = new FakeAdapter();
  let pluginEntries: Record<
    string,
    { config: McpServerConfig; pluginId: string; pluginName: string }
  > = {
    "plugin:demo:main": {
      config: { type: "stdio", command: "node", args: ["server.mjs"] },
      pluginId: "demo@market",
      pluginName: "demo",
    },
  };
  const service = new McpServiceImpl(
    configPath,
    adapter as unknown as McpAdapter,
    Promise.resolve(),
    async () => pluginEntries,
  );
  try {
    await service.save({
      servers: { user: { type: "http", url: "https://example.test/mcp" } },
    });
    assert.deepEqual(Object.keys(adapter.connected.at(-1)!).sort(), [
      "plugin:demo:main",
      "user",
    ]);
    // 插件配置是只读投影，绝不写进用户 mcp.json。
    const file = readFileSync(configPath, "utf8");
    assert.match(file, /"user"/);
    assert.doesNotMatch(file, /plugin:demo:main/);

    const snapshot = await service.list();
    const pluginRow = snapshot.servers.find((server) => server.name === "plugin:demo:main");
    assert.equal(pluginRow?.source, "plugin");
    assert.equal(pluginRow?.pluginId, "demo@market");
    assert.equal(pluginRow?.pluginName, "demo");
    assert.equal(snapshot.servers.find((server) => server.name === "user")?.source, "user");

    adapter.revalidated = [];
    await service.probe();
    assert.deepEqual(adapter.revalidated.sort(), ["plugin:demo:main", "user"]);

    pluginEntries = {};
    await service.reloadPluginServers();
    assert.deepEqual(Object.keys(adapter.connected.at(-1)!), ["user"]);
    assert.equal(
      (await service.list()).servers.some((server) => server.source === "plugin"),
      false,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
