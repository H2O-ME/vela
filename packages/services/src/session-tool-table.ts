import {
  ToolRegistry,
  createSkillTool,
  defaultTools,
  registerMcpTools,
} from "@vela/agent-core";
import type { McpPort, SkillPort } from "@vela/shared";

/**
 * 会话运行时的工具表组装与轮内刷新。
 *
 * 从 SessionRuntime 拆出来是因为两件事是同一个关注点（"本轮能用哪些工具"），
 * 而且轮内刷新（ZCode tools/list_changed 轮内重建）已经长出了自己的状态机
 * （revision 比较 + 表缓存），留在 runtime 里只会让它继续超过行数上限。
 */

/**
 * 组装本轮工具表：内置 + 技能 + MCP；重名注册期抛错（配置错误应显式失败）。
 *
 * `Skill` 只在有端口时注册：ZCode 也按 `includeSkill` 决定是否暴露
 * （`handlers/index.ts:283-285`）。没有技能设施时列一个永远报错的工具，
 * 只会诱导模型反复调用失败。
 */
export function buildToolRegistry(
  mcp: McpPort | undefined,
  skillPort?: SkillPort,
): ToolRegistry {
  const registry = new ToolRegistry(defaultTools);
  if (skillPort) {
    registry.merge(new ToolRegistry([createSkillTool(skillPort)]));
  }
  if (mcp) {
    registerMcpTools(registry, mcp, mcp.listTools());
  }
  return registry;
}

export interface ToolTable {
  tools: ToolRegistry;
  refreshTools: () => ToolRegistry;
}

/**
 * 轮内工具表刷新（ZCode tools/list_changed 轮内重建）。
 *
 * 每次模型请求前由 agent loop 调用：MCP `listRevision` 变了才重建
 * （revision 在列表真正落到快照后才递增），否则沿用当前表。
 * 重建本身只是换 Map，不做 IO。
 *
 * 没有 MCP 端口时返回 null，调用方退化为"整轮一张表"。
 * 技能表不随时间变化（端口每次调用都重新扫描），因此不进重建条件。
 */
export function createToolTableRefresher(
  mcp: McpPort | undefined,
  skillPort?: SkillPort,
): ToolTable | null {
  if (!mcp) return null;
  // toolListRevision 是端口上的可选能力：不提供时退化为"整轮一张表"。
  let current = buildToolRegistry(mcp, skillPort);
  let revision = mcp.toolListRevision?.() ?? 0;
  return {
    tools: current,
    refreshTools: () => {
      const latest = mcp.toolListRevision?.() ?? revision;
      if (latest !== revision) {
        revision = latest;
        current = buildToolRegistry(mcp, skillPort);
      }
      return current;
    },
  };
}
