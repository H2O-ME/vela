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
    writeFileSync(configPath, "{ not json", "utf8");
    const snapshot = await service.list();
    assert.equal(snapshot.servers.length, 0);
    assert.ok(snapshot.error);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
