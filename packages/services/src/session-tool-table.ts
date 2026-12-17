import {
  ToolRegistry,
  type BackgroundBashPort,
  bashTool,
  createBashTool,
  createAgentTools,
  createSkillTool,
  defaultTools,
  registerMcpTools,
} from "@vela/agent-core";
import {
  AGENT_TOOL_NAME,
  TASK_TOOL_NAME,
  isAuxiliarySessionKind,
  type McpPort,
  type SkillPort,
  type SubagentPort,
} from "@vela/shared";

/**
 * 会话运行时的工具表组装与轮内刷新。
 *
 * 从 SessionRuntime 拆出来是因为两件事是同一个关注点（"本轮能用哪些工具"），
 * 而且轮内刷新（ZCode tools/list_changed 轮内重建）已经长出了自己的状态机
 * （revision 比较 + 表缓存），留在 runtime 里只会让它继续超过行数上限。
 */

/**
 * 组装本轮工具表：内置 + 技能 + MCP + Agent；重名注册期抛错（配置错误应显式失败）。
 *
 * `Skill` 只在有端口时注册：ZCode 也按 `includeSkill` 决定是否暴露
 * （`handlers/index.ts:283-285`）。没有技能设施时列一个永远报错的工具，
 * 只会诱导模型反复调用失败。`Agent`/`Task` 同一约定（ZCode `subagent.enabled`
 * 门控）：没有 runner 端口就不暴露。
 *
 * `toolPolicy` 是 child 侧的工具收敛（ZCode `filterSubagentChildToolNames`
 * + `getAllowedTools` 的同职责参数）：`allow` 是 profile 显式名单（Explore），
 * `disallow` 是强制剔除名单（auxiliary 会话的派发工具）。
 */
export interface ToolPolicy {
  allow?: readonly string[];
  disallow?: ReadonlySet<string>;
}

/**
 * 本轮的工具策略（ZCode `filterSubagentChildToolNames` + `getAllowedTools`）。
 *
 * 派发工具对 auxiliary 会话强制剔除——这是防御线：任何路径在 subagent_child
 * 会话里开轮都不给嵌套子代理，不依赖调用方自觉。
 */
export function createTurnToolPolicy(
  sessionKind: string | undefined,
  allowToolNames?: readonly string[],
  disallowToolNames?: readonly string[],
): ToolPolicy | undefined {
  const disallow = new Set(disallowToolNames);
  if (isAuxiliarySessionKind(sessionKind)) {
    disallow.add(AGENT_TOOL_NAME);
    disallow.add(TASK_TOOL_NAME);
  }
  if (!allowToolNames && disallow.size === 0) return undefined;
  return {
    ...(allowToolNames ? { allow: allowToolNames } : {}),
    ...(disallow.size > 0 ? { disallow } : {}),
  };
}

export function buildToolRegistry(
  mcp: McpPort | undefined,
  skillPort?: SkillPort,
  subagentPort?: SubagentPort,
  toolPolicy?: ToolPolicy,
  backgroundBash?: BackgroundBashPort,
): ToolRegistry {
  const tools = defaultTools.map((tool) => tool === bashTool && backgroundBash ? createBashTool(backgroundBash) : tool);
  if (skillPort) {
    tools.push(createSkillTool(skillPort));
  }
  if (subagentPort) {
    tools.push(...createAgentTools(subagentPort));
  }
  const registry = new ToolRegistry(tools);
  if (mcp) {
    registerMcpTools(registry, mcp, mcp.listTools());
  }
  // allow/disallow 对 child 开放的 MCP 工具同样适用（ZCode allowlist 作用于
  // 全部工具面，不只是内建），所以过滤必须排在 MCP 注册之后。
  if (toolPolicy) {
    return new ToolRegistry(
      registry.list().filter((tool) => {
        if (toolPolicy.disallow?.has("*") || toolPolicy.disallow?.has(tool.name)) return false;
        if (toolPolicy.allow && !toolPolicy.allow.includes(tool.name)) {
          return false;
        }
        return true;
      }),
    );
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
  subagentPort?: SubagentPort,
  toolPolicy?: ToolPolicy,
  backgroundBash?: BackgroundBashPort,
): ToolTable | null {
  if (!mcp) return null;
  // toolListRevision 是端口上的可选能力：不提供时退化为"整轮一张表"。
  const build = () => buildToolRegistry(mcp, skillPort, subagentPort, toolPolicy, backgroundBash);
  let current = build();
  let revision = mcp.toolListRevision?.() ?? 0;
  return {
    tools: current,
    refreshTools: () => {
      const latest = mcp.toolListRevision?.() ?? revision;
      if (latest !== revision) {
        revision = latest;
        current = build();
      }
      return current;
    },
  };
}
