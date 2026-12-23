import type { McpServerConfig, McpSnapshot } from "@vela/shared";
import type { IMcpService } from "./service.js";
import { loadMcpConfig, saveMcpConfig } from "../mcp-config.js";
import type { McpAdapter } from "../mcp-adapter.js";

export interface PluginMcpServerEntry {
  config: McpServerConfig;
  pluginId: string;
  pluginName: string;
}

export type PluginMcpServersProvider = () => Promise<
  Record<string, PluginMcpServerEntry>
>;

/**
 * MCP 设置服务实现。
 *
 * 保存后立即重连：`connectConfiguredServers` 会先关闭配置里已删除的服务器，
 * 再按新配置逐条连接。runtime 每轮从同一个 adapter 取工具，所以下一次发送
 * 就能看到新工具，不需要重启 Host。
 *
 * 连接集合 = 启用插件的 MCP（只读投影，`pluginServers`）+ 用户 `mcp.json`
 * （后者同名优先）。设置页的 `list()/save()` 只读写用户配置；插件配置永远
 * 不写进 `mcp.json`，启停/安装/卸载由 Host 调 `reloadPluginServers()` 收敛。
 */
export class McpServiceImpl implements IMcpService {
  constructor(
    private readonly configPath: string,
    private readonly adapter: McpAdapter,
    private pendingConfig: Promise<unknown> = Promise.resolve(),
    private readonly pluginServers?: PluginMcpServersProvider,
  ) {}

  private async resolvePluginServers(): Promise<
    Record<string, PluginMcpServerEntry>
  > {
    if (!this.pluginServers) return {};
    try {
      return await this.pluginServers();
    } catch {
      return {};
    }
  }

  private async combinedServers(
    userServers: Record<string, McpServerConfig>,
    pluginEntries?: Record<string, PluginMcpServerEntry>,
  ): Promise<Record<string, McpServerConfig>> {
    const plugins = pluginEntries ?? (await this.resolvePluginServers());
    return {
      ...Object.fromEntries(
        Object.entries(plugins).map(([name, entry]) => [name, entry.config]),
      ),
      ...userServers,
    };
  }

  async list(): Promise<McpSnapshot> {
    const loaded = loadMcpConfig(this.configPath);
    return this.snapshot(loaded.servers, loaded.error ?? null);
  }

  async probe(): Promise<McpSnapshot> {
    const loaded = loadMcpConfig(this.configPath);
    const pluginEntries = await this.resolvePluginServers();
    const combined = await this.combinedServers(loaded.servers, pluginEntries);
    // 照 ZCode `revalidateConnection`：先 ping，活则复用，死则重连。
    // 旧实现只 ping 不重连，一次瞬时断连之后除了改配置再保存就没有恢复入口。
    // 每条服务器单独兜错：一条坏配置不该让整次刷新抛错、其余状态丢失。
    await Promise.all(
      Object.entries(combined).map(async ([name, config]) => {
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
      await this.adapter.connectConfiguredServers(
        await this.combinedServers(input.servers),
      );
      return this.snapshot(input.servers, null);
    });
    this.pendingConfig = saved.catch(() => undefined);
    return saved;
  }

  /**
   * 插件启停/安装/卸载后重新收敛连接：用户配置不变，只重算插件 MCP 集合。
   * 与用户保存共用同一条写队列，避免两次 connectConfiguredServers 交错。
   */
  reloadPluginServers(): Promise<void> {
    const run = this.pendingConfig.then(async () => {
      const current = loadMcpConfig(this.configPath);
      if (current.error) return;
      await this.adapter.connectConfiguredServers(
        await this.combinedServers(current.servers),
      );
    });
    this.pendingConfig = run.catch(() => undefined);
    return run;
  }

  private async snapshot(
    servers: Record<string, McpServerConfig>,
    error: string | null,
  ): Promise<McpSnapshot> {
    const statuses = this.adapter.status();
    const pluginEntries = await this.resolvePluginServers();
    return {
      servers: [
        ...Object.entries(servers).map(([name, config]) => ({
          name,
          config,
          status: statuses[name] ?? { kind: "disconnected" as const, toolCount: 0 },
          source: "user" as const,
        })),
        // 用户 mcp.json 同名配置优先并遮蔽插件条目（与连接合并顺序一致）。
        ...Object.entries(pluginEntries)
          .filter(([name]) => !(name in servers))
          .map(([name, entry]) => ({
            name,
            config: entry.config,
            status: statuses[name] ?? { kind: "disconnected" as const, toolCount: 0 },
            source: "plugin" as const,
            pluginId: entry.pluginId,
            pluginName: entry.pluginName,
          })),
      ],
      error,
    };
  }
}
