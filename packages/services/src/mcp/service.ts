import {
  ServiceChannels,
  type McpServerConfig,
  type McpSnapshot,
} from "@vela/shared";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * MCP 设置服务。
 *
 * 文件是配置的权威来源（`<userData>/mcp.json`），服务只负责：
 * - 读出配置 + 适配器的当前连接状态；
 * - 整体保存配置并重连（增删改同一条路径）；
 * - 只切 enabled 时也走保存，保证文件与连接状态一致。
 *
 * 与 ZCode 的差异：ZCode 是 `mcp` 设置分区 + 每个服务器独立表单/凭证存储；
 * Vela 首版用整份表单 + JSON 编辑 env/headers，未实现 OAuth 与插件资源。
 */
export interface IMcpService {
  list(): Promise<McpSnapshot>;
  /**
   * 显式探活（ZCode `refreshMcpServerStatusList({ mode: "status" })`）。
   * HTTP/SSE 服务器被停掉不会派发 close，status() 会长期停在 connected；
   * ping 是唯一能提前暴露"无声死亡"的手段。返回探活后的新快照。
   */
  probe(): Promise<McpSnapshot>;
  save(input: {
    servers: Record<string, McpServerConfig>;
  }): Promise<McpSnapshot>;
}

export const IMcpService = createServiceDescriptor<IMcpService>(
  ServiceChannels.Mcp,
);
