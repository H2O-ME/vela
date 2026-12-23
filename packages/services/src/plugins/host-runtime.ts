import type { PluginsMutationResult } from "@vela/shared";
import type { PluginMcpServerEntry } from "../mcp/impl.js";
import type { IPluginsService } from "./contract.js";
import { createPluginsService } from "./service.js";
import { resolvePluginStorePaths } from "./store.js";
import {
  resolveEnabledPluginMcpServers,
  type PluginMcpResolution,
} from "./mcp-servers.js";
import type {
  EnabledPluginCommandRoot,
  EnabledPluginProjection,
} from "./projections.js";

/**
 * Host 装配用的插件运行时门面。
 *
 * 把插件服务构造、启用投影、插件 MCP 解析与变更通知收在一处，Host 只在
 * 装配点注入依赖，不重复持有插件状态。插件变更（安装/卸载/启停/刷新市场）
 * 后广播一次 `onDidChange`，由 MCP 运行时重新收敛连接——市场与技能/命令
 * 都是读时投影，只有 MCP 需要显式重连。
 */

export interface HostPluginsService extends IPluginsService {
  listEnabledPluginProjections(): Promise<EnabledPluginProjection[]>;
  listEnabledPluginCommandRoots(): Promise<EnabledPluginCommandRoot[]>;
  readStoredState(): Promise<{
    marketplaces: Array<import("./store.js").KnownMarketplaceRecord>;
    installed: Array<import("./store.js").InstalledPluginRecord>;
  }>;
}

export interface HostPluginRuntime {
  service: HostPluginsService;
  listEnabledPluginProjections(): Promise<EnabledPluginProjection[]>;
  listEnabledPluginCommandRoots(): Promise<EnabledPluginCommandRoot[]>;
  resolveMcpServerEntries(): Promise<Record<string, PluginMcpServerEntry>>;
  resolveMcpResolution(): Promise<PluginMcpResolution>;
  onDidChange(listener: () => void): () => void;
}

export function createHostPluginRuntime(input: {
  pluginsDir: string;
  cliConfigFile: string;
  homeDirectory: string;
  /** `${ZCODE_PROJECT_DIR}` 的展开目录（Host 注入项目根或用户目录兜底）。 */
  projectDirectory: () => string;
}): HostPluginRuntime {
  const base = createPluginsService({
    pluginsDir: input.pluginsDir,
    cliConfigFile: input.cliConfigFile,
    homeDirectory: input.homeDirectory,
  });
  const paths = resolvePluginStorePaths(input.pluginsDir);
  const listeners = new Set<() => void>();
  const notify = (): void => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // 监听者失败不能影响插件写操作的结果。
      }
    }
  };
  const withNotify = <T>(run: () => Promise<T>): Promise<T> =>
    run().then((result) => {
      notify();
      return result;
    });
  const service: HostPluginsService = {
    ...base,
    async addMarketplace(params): Promise<PluginsMutationResult> {
      return withNotify(() => base.addMarketplace(params));
    },
    async removeMarketplace(params): Promise<PluginsMutationResult> {
      return withNotify(() => base.removeMarketplace(params));
    },
    async updateMarketplace(params): Promise<PluginsMutationResult> {
      return withNotify(() => base.updateMarketplace(params));
    },
    async installPlugin(params): Promise<PluginsMutationResult> {
      return withNotify(() => base.installPlugin(params));
    },
    async uninstallPlugin(params): Promise<PluginsMutationResult> {
      return withNotify(() => base.uninstallPlugin(params));
    },
    async setPluginEnabled(params): Promise<PluginsMutationResult> {
      return withNotify(() => base.setPluginEnabled(params));
    },
  };
  const resolveMcpResolution = (): Promise<PluginMcpResolution> =>
    resolveEnabledPluginMcpServers({
      paths,
      storageRoot: input.pluginsDir,
      cliConfigFile: input.cliConfigFile,
      projectDirectory: input.projectDirectory(),
    });
  return {
    service,
    listEnabledPluginProjections: () => service.listEnabledPluginProjections(),
    listEnabledPluginCommandRoots: () => service.listEnabledPluginCommandRoots(),
    async resolveMcpServerEntries() {
      const resolution = await resolveMcpResolution();
      return Object.fromEntries(
        resolution.servers.map((server) => [
          server.serverName,
          {
            config: server.config,
            pluginId: server.pluginId,
            pluginName: server.pluginName,
          },
        ]),
      );
    },
    resolveMcpResolution,
    onDidChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
