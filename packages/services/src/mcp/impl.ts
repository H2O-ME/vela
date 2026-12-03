import type { McpServerConfig, McpSnapshot } from "@vela/shared";
import type { IMcpService } from "./service.js";
import { loadMcpConfig, saveMcpConfig } from "../mcp-config.js";
import type { McpAdapter } from "../mcp-adapter.js";

/**
 * MCP 设置服务实现。
 *
 * 保存后立即重连：`connectConfiguredServers` 会先关闭配置里已删除的服务器，
 * 再按新配置逐条连接。runtime 每轮从同一个 adapter 取工具，所以下一次发送
 * 就能看到新工具，不需要重启 Host。
 */
export class McpServiceImpl implements IMcpService {
  constructor(
    private readonly configPath: string,
    private readonly adapter: McpAdapter,
  ) {}

  async list(): Promise<McpSnapshot> {
    const loaded = loadMcpConfig(this.configPath);
    return this.snapshot(loaded.servers, loaded.error ?? null);
  }

  async probe(): Promise<McpSnapshot> {
    const loaded = loadMcpConfig(this.configPath);
    // 探活会更新 adapter 内部的 status（失败者改为 disconnected +
    // unexpected_disconnect），再读快照即可反映真实连接态。
    await Promise.all(
      Object.entries(loaded.servers).map(async ([name, config]) => {
        if (config.enabled === false) return;
        await this.adapter.pingServer(name);
      }),
    );
    return this.snapshot(loaded.servers, loaded.error ?? null);
  }

  async save(input: {
    servers: Record<string, McpServerConfig>;
  }): Promise<McpSnapshot> {
    saveMcpConfig(this.configPath, input.servers);
    // 连接失败按服务器记录，不抛出：一条坏配置不该让整次保存失败，
    // 用户需要在列表里看到"哪条坏了"再修改。
    await this.adapter.connectConfiguredServers(input.servers);
    return this.snapshot(input.servers, null);
  }

  private snapshot(
    servers: Record<string, McpServerConfig>,
    error: string | null,
  ): McpSnapshot {
    const statuses = this.adapter.status();
    return {
      servers: Object.entries(servers).map(([name, config]) => ({
        name,
        config,
        status: statuses[name] ?? { kind: "disconnected", toolCount: 0 },
      })),
      error,
    };
  }
}
