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

import type { ExternalReadScope, TodoItem } from "@vela/shared";
import type { ReadFileStateMap } from "./read-state.js";

export type ToolSideEffect = "none" | "read" | "write" | "execute";

export interface FileChange {
  relativePath: string;
  before: string | null;
  after: string | null;
}

export interface FileApproval {
  path: string;
  before: string | null;
  identity: string | null;
  detail: Record<string, unknown>;
  /** Edit 只计算一次替换结果，让实际写入与用户看到的预览使用同一份内容。 */
  edit?: { content: string; replacements: number };
}

export interface ToolContext {
  /** 会话所属项目的根目录；所有文件类工具的路径解析基准。 */
  readonly rootPath: string;
  readonly sessionId: string;
  /** 本次工具调用 id（ZCode `context.toolCallId`）：子代理完成通知据此回写父会话工具行。 */
  readonly toolCallId: string;
  readonly signal: AbortSignal;
  /** Host grants access to this external target before the file tool reads it. */
  requestExternalRead?(scope: ExternalReadScope): Promise<void>;
  onReadAccessReady?(): void;
  /** 供工具向 UI 汇报中间进度（例如长命令输出）。 */
  reportProgress(text: string): void;
  /**
   * 会话级"已读文件"状态。
   *
   * 由 runtime 持有并跨 turn 传入（ZCode 的 `context.readFileState` 同形）：
   * 第 1 轮 Read 过的文件，第 2 轮 Edit 仍算"读过"。Read/Write/Edit 三个
   * 工具共享同一张 map；别的工具不要读写它。
   */
  readonly readFileState: ReadFileStateMap;
  readonly approvedFile?: FileApproval;
  prepareFileChange?(change: FileChange): (status: "unchanged" | "uncertain") => void;
  /**
   * 记录一次文件写入的前后内容（ZCode `CheckpointCreated` 的 Vela 等价物）。
   *
   * 由 runtime 按轮收集，用于轮尾文件变更摘要与「撤销本轮文件修改」。
   * 工具只上报事实，不决定是否可撤销；没注入时（单元测试 / 无 checkpoint
   * 场景）工具照常工作，不产生副作用记录。
   */
  recordFileChange?(change: FileChange): void;
  /** 读取会话任务清单（TodoRead）；未注入时返回空数组。 */
  readTodos?(): TodoItem[];
  /** 整体替换会话任务清单（TodoWrite）；未注入时 no-op。 */
  writeTodos?(todos: TodoItem[]): void;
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
   * 同一轮内可与其他工具并行执行（ZCode `metadata.concurrentSafe`）。
   *
   * 只有真正只读、且不修改共享状态（readFileState 之外）的工具才可置 true。
   * 写入/命令/清单类工具必须串行：它们的执行顺序就是用户看到的顺序。
   */
  readonly concurrentSafe?: boolean;
  /**
   * 是否需要用户授权。**这是显式声明，不从 sideEffect 反推。**
   *
   * 对齐 ZCode 的工具元数据字段（`needsApproval: boolean`）：
   * ZCode 的 `permission/service.ts` 里 `needsApproval` 依次回退到
   * `toolCapability.permission.needsApproval` → `toolCapability.needsApproval`
   * → `!isReadOnlyTool(toolName)`，也就是"工具自己声明，缺省才按只读推断"。
   *
   * 之所以不从 sideEffect 推导：两者不是同义词。例如一个只读工具也可能
   * 需要用户确认"要看哪个仓库"；反过来，某些 write 工具（如写进临时区）
   * 在产品上允许静默执行。用推导代替声明会让这类区分无处表达，
   * 也会让"谁在决定授权"变成两处逻辑各判一遍。
   */
  readonly needsApproval: boolean;
  /** Read/Glob/Grep notify the dispatcher after their path-specific authorization. */
  readonly requiresReadPath?: true;
  prepareFileApproval?(args: unknown, context: ToolContext): Promise<FileApproval>;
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
      if (this.tools.has(tool.name))
        throw new Error(`Duplicate tool: ${tool.name}`);
      this.tools.set(tool.name, tool);
    }
  }

  get(name: string): AgentTool | undefined {
    return this.tools.get(name);
  }

  list(): AgentTool[] {
    return [...this.tools.values()];
  }

  schemas(): Array<{
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
  }> {
    return this.list().map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    }));
  }

  /**
   * 并入另一批工具（例如 MCP 服务器提供的工具）。
   *
   * 重名拒绝而不是覆盖：工具重名会让模型的调用意图变得不可预测
   * （它以为在调 A，实际执行 B），这属于配置错误，必须在装配期暴露，
   * 而不是等到某次调用出错。ZCode 的 registry 对同名注册同样直接失败。
   *
   * 先整体校验再写入：否则冲突发生在批次中间时，registry 会停留在
   * "一半新一半旧"的状态，而调用方看到的是抛错、以为什么都没发生。
   */
  merge(other: ToolRegistry): void {
    for (const tool of other.list()) {
      const existing = this.tools.get(tool.name);
      if (existing) throw new Error(`Duplicate tool: ${tool.name}`);
    }
    for (const tool of other.list()) this.tools.set(tool.name, tool);
  }
}
