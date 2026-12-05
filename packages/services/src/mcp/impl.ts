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
    private pendingConfig: Promise<unknown> = Promise.resolve(),
  ) {}

  async list(): Promise<McpSnapshot> {
    const loaded = loadMcpConfig(this.configPath);
    return this.snapshot(loaded.servers, loaded.error ?? null);
  }

  async probe(): Promise<McpSnapshot> {
    const loaded = loadMcpConfig(this.configPath);
    // 照 ZCode `revalidateConnection`：先 ping，活则复用，死则重连。
    // 旧实现只 ping 不重连，一次瞬时断连之后除了改配置再保存就没有恢复入口。
    // 每条服务器单独兜错：一条坏配置不该让整次刷新抛错、其余状态丢失。
    await Promise.all(
      Object.entries(loaded.servers).map(async ([name, config]) => {
        if (config.enabled === false) return;
        try {
          await this.adapter.revalidateServer(name, config);
        } catch {
          // 失败已由适配器落成 failed + failureKind，快照会如实反映；
          // 这里只阻止单条异常冒成整次 probe 的 rejection。
        }
      }),
    );
    // 探活过程中用户可能已保存新配置，返回与当前配置匹配的状态。
    return this.list();
  }

  save(input: {
    servers: Record<string, McpServerConfig>;
  }): Promise<McpSnapshot> {
    const saved = this.pendingConfig.then(async () => {
      const current = loadMcpConfig(this.configPath);
      if (current.error) throw new Error("MCP 配置无法读取，原文件已保留。" + current.error);
      saveMcpConfig(this.configPath, input.servers);
      await this.adapter.connectConfiguredServers(input.servers);
      return this.snapshot(input.servers, null);
    });
    this.pendingConfig = saved.catch(() => undefined);
    return saved;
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
