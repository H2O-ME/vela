import { ToolRegistry, type AgentTool } from "./tool.js";
import {
  MCP_TOOL_NAME_PREFIX,
  mcpToolNeedsApproval,
  mcpToolRiskLevel,
  parseMcpToolName,
  toMcpToolName,
  type McpPort,
  type McpToolDescriptor,
} from "@vela/shared";

/**
 * MCP 工具桥接：把 MCP 的 `McpToolDescriptor` 投影成 Vela 的 `AgentTool`。
 *
 * 对齐 ZCode `apps/zcode-cli/packages/core/src/mcp/index.ts` 的 `registerMcpTools` /
 * `createMcpToolEntry`：本层**不认识 MCP SDK**，只通过 `McpPort` 调用，
 * 因此测试里可以注入假端口，不必真的拉起子进程。
 *
 * 三条必须照抄的规则：
 *
 * 1. **`needsApproval` 恒为 true**，与服务器声明的 `readOnlyHint` 无关。
 *    ZCode 原文就是 `const needsApproval = true;`。理由：注解由外部服务器
 *    自己声明，没有任何强制力，一个自称只读的服务器照样能删文件。
 *    注解只用于风险分级（决定弹窗措辞），不用于跳过询问。
 *
 * 2. **工具名用 `mcp__<server>__<tool>`**，由 descriptor 上的 `name` 优先决定，
 *    缺失时才现场拼。命名规则只存在于 `@vela/shared` 一处。
 *
 * 3. **同批注册时重名必须抛错**，不能静默覆盖。两个服务器净化后同名
 *    （例如 `my-server` 与 `my.server` 都变成 `my_server`）会让模型的调用
 *    意图落到错误的服务器上 —— 这属于配置错误，应当在装配期暴露。
 */

export interface McpToolBridgeOptions {
  /** 本次注册允许的工具名白名单；缺省表示全部。 */
  allowedTools?: readonly string[];
  /** 禁止的工具名；与 allowedTools 同时命中时拒绝优先。 */
  disallowedTools?: readonly string[];
}

export function createMcpAgentTools(
  port: McpPort,
  descriptors: readonly McpToolDescriptor[],
  options: McpToolBridgeOptions = {},
): AgentTool[] {
  const allowed = options.allowedTools ? new Set(options.allowedTools) : undefined;
  const disallowed = options.disallowedTools ? new Set(options.disallowedTools) : undefined;

  const tools: AgentTool[] = [];
  for (const descriptor of descriptors) {
    const name = toMcpToolName(descriptor);
    if (allowed && !allowed.has(name)) continue;
    if (disallowed?.has(name)) continue;
    tools.push(createMcpAgentTool(port, descriptor, name));
  }
  return tools;
}

/**
 * 把 MCP 工具注册进既有 registry。
 *
 * 返回实际注册的工具名，供调用方写日志或做 UI 展示：注册失败（重名）会抛错，
 * 因此"注册了什么"不能靠调用方自己猜。
 */
export function registerMcpTools(
  registry: ToolRegistry,
  port: McpPort,
  descriptors: readonly McpToolDescriptor[],
  options: McpToolBridgeOptions = {},
): string[] {
  const tools = createMcpAgentTools(port, descriptors, options);
  // 复用 ToolRegistry 的重名检测：它在构造时拒绝重复，这里逐个 register 需要同样保证。
  // 因此先构造一个新 registry 来验证，再整体合并 —— 避免"注册了一半才抛错"。
  const staged = new ToolRegistry(tools);
  registry.merge(staged);
  return tools.map((tool) => tool.name);
}

function createMcpAgentTool(
  port: McpPort,
  descriptor: McpToolDescriptor,
  name: string,
): AgentTool {
  const riskLevel = mcpToolRiskLevel(descriptor.annotations);

  return {
    name,
    description: buildDescription(descriptor, riskLevel),
    inputSchema: descriptor.inputSchema,
    // MCP 工具一律按"执行"处理：外部进程/远端服务的能力不可知，
    // 保守地按最强副作用对待，让 UI 的风险提示与执行类工具一致。
    sideEffect: "execute",
    // 恒 true，不看 annotations。见文件头第 1 条。
    needsApproval: mcpToolNeedsApproval(),

    async invoke(args, context) {
      // descriptor 上的 serverName/toolName 是**路由**信息，与模型可见名解耦：
      // 模型看到的是 sanitize 后的 `mcp__a_b__t`，而真实服务器名可能是 `a.b`。
      // 用解析出来的名字去调用会打错服务器，因此这里必须用 descriptor 原值。
      const result = await port.callTool(
        {
          serverName: descriptor.serverName,
          toolName: descriptor.toolName,
          arguments: args,
        },
        {
          signal: context.signal,
          onProgress: (progress) => {
            // 进度文本仅在服务器给了 message 时才上报，避免刷屏无信息的百分比。
            if (progress.message) context.reportProgress(progress.message);
          },
        },
      );

      return { text: result.content, isError: result.isError };
    },
  };
}

/**
 * 构造模型可见的工具描述。
 *
 * 把来源服务器与风险等级写进描述的用意：模型在选择工具时需要知道这是
 * 外部能力（结果可信度与本地工具不同），这会影响它是否需要交叉验证。
 */
function buildDescription(descriptor: McpToolDescriptor, riskLevel: string): string {
  const parts: string[] = [];
  const base = descriptor.description?.trim();
  if (base) parts.push(base);
  parts.push(
    `(MCP tool provided by external server "${descriptor.serverName}"; risk: ${riskLevel})`,
  );
  return parts.join(" ");
}

/**
 * 宏：把一个"工具名 → 服务器/工具"的映射整体喂给桥接层。
 *
 * 目前不参与运行时逻辑，但它是 `parseMcpToolName` 的唯一现实用途 ——
 * 当 UI 需要展示"这个工具属于哪个服务器"时，从模型可见名反解。
 * 放在这里而不是 UI 里，是为了让反解规则与拼接规则同源。
 */
export function describeMcpToolOrigin(
  name: string,
): { serverName: string; toolName: string } | undefined {
  if (!name.startsWith(MCP_TOOL_NAME_PREFIX)) return undefined;
  return parseMcpToolName(name);
}
