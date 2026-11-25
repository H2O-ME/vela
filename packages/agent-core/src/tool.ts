/**
 * 工具契约。
 *
 * 对齐 ZCode `apps/zcode-cli/packages/core/src/tool` 与 `contracts/src/interfaces`：
 * - 工具是纯声明 + execute，不自己决定是否需要授权 —— 权限由 broker 统一裁决。
 * - `readOnly` 是权限策略的输入之一，而不是执行路径的开关：只读工具也可能被拒绝。
 * - `sideEffectScope` 让 UI 能提前告知用户影响面（改文件 / 执行命令 / 仅读）。
 *
 * 与 ZCode 的差异：ZCode 的工具声明更丰富（category、dynamic exposure、tool search
 * 索引等）。Vela 当前只需要区分"是否需要授权"与"影响面"，其余字段等真实需求出现再加，
 * 避免留下永远没人读的字段。
 */

export type ToolSideEffect = "none" | "read" | "write" | "execute";

export interface ToolContext {
  /** 会话所属项目的根目录；所有文件类工具的路径解析基准。 */
  readonly rootPath: string;
  readonly sessionId: string;
  readonly signal: AbortSignal;
  /** 供工具向 UI 汇报中间进度（例如长命令输出）。 */
  reportProgress(text: string): void;
}

export interface ToolResult {
  /** 返回给模型的文本。这是模型唯一能看到的内容。 */
  text: string;
  isError?: boolean;
}

export interface AgentTool {
  readonly name: string;
  readonly description: string;
  /** JSON Schema；同时用于 Provider 调用与入参校验。 */
  readonly inputSchema: Record<string, unknown>;
  readonly sideEffect: ToolSideEffect;
  /**
   * 执行体。方法名用 `invoke` 而非 `execute`：工具接收的是已解析的结构化参数，
   * 不是待执行的命令文本；命名上避免与"执行外部命令"混淆。
   */
  invoke(args: unknown, context: ToolContext): Promise<ToolResult>;
}

export class ToolRegistry {
  private readonly tools = new Map<string, AgentTool>();

  constructor(tools: readonly AgentTool[] = []) {
    for (const tool of tools) {
      if (this.tools.has(tool.name)) throw new Error(`Duplicate tool: ${tool.name}`);
      this.tools.set(tool.name, tool);
    }
  }

  get(name: string): AgentTool | undefined {
    return this.tools.get(name);
  }

  list(): AgentTool[] {
    return [...this.tools.values()];
  }

  schemas(): Array<{ name: string; description: string; inputSchema: Record<string, unknown> }> {
    return this.list().map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    }));
  }
}
