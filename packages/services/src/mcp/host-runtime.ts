import { McpAdapter, type McpAdapterOptions } from "../mcp-adapter.js";
import { loadMcpConfig } from "../mcp-config.js";
import { McpServiceImpl, type PluginMcpServersProvider } from "./impl.js";

/**
 * Host 装配用的 MCP 运行时。
 *
 * 负责把用户 `mcp.json` 与启用插件的 MCP 服务器合并后连接：插件 server 用
 * `plugin:<plugin-name>:<server>` 命名空间，用户同名配置优先（与 ZCode
 * `resolveAppRuntimeConfig` 的合并顺序一致）。同时把同一个 `pluginServers`
 * 源交给 `McpServiceImpl`，保存/探活/插件变更重连都走同一份合并规则。
 */
export interface HostMcpRuntime {
  adapter: McpAdapter;
  service: McpServiceImpl;
  initialConnection: Promise<void>;
}

export function createHostMcpRuntime(input: {
  mcpFile: string;
  pluginServers: PluginMcpServersProvider;
  logger: NonNullable<McpAdapterOptions["logger"]>;
}): HostMcpRuntime {
  const config = loadMcpConfig(input.mcpFile);
  if (config.error) {
    input.logger.warn("mcp config invalid", { error: config.error });
  }
  const adapter = new McpAdapter({
    // 适配器内部按白名单过滤，Host 只交出自己的环境；不把整个 process.env
    // 直接塞进子进程（与 bash 工具同一套边界）。
    env: process.env,
    logger: input.logger,
  });
  // 桌面启动不依赖外部 MCP 的握手速度，后台连接；插件解析失败不阻断用户配置。
  const initialConnection = input
    .pluginServers()
    .catch(() => ({}))
    .then((plugin) =>
      adapter.connectConfiguredServers({
        ...Object.fromEntries(
          Object.entries(plugin).map(([name, entry]) => [name, entry.config]),
        ),
        ...config.servers,
      }),
    )
    .then(() => undefined)
    .catch((error: unknown) => {
      input.logger.warn("initial MCP connection interrupted", { error: String(error) });
    });
  const service = new McpServiceImpl(
    input.mcpFile,
    adapter,
    initialConnection,
    input.pluginServers,
  );
  return { adapter, service, initialConnection };
}
