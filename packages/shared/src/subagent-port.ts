import { z } from "zod";

/**
 * 子代理（Agent 工具）端口契约（照 ZCode `contracts/src/interfaces/subagent.port.ts`）。
 *
 * 这是 agent-core（工具层，不知道 services）与 services（真正跑子代理）之间的边界：
 * agent-core 声明端口，Host 注入实现。与 `skills-port.ts` 完全同构。
 *
 * 关键语义（照 ZCode）：
 * - 子代理会话是 auxiliary/read-only，不进普通会话/任务列表（不对侧栏产生行）。
 * - 父 turn 的 AbortSignal 必须转发到子执行；转后台后解除转发（后台 agent 不随父回合死）。
 * - 禁止嵌套：子代理的工具池里不再有 Agent 工具。
 * - runId ≡ taskId；每次执行有 executionId 代次，防止迟到 Stop 停掉恢复后的新执行。
 */

/** 任务状态（ZCode `SubagentTaskStatus`）。 */
export const SubagentTaskStatusSchema = z.enum([
  "running",
  "completed",
  "failed",
  "cancelled",
  "killed",
  "stopped",
  "lost",
]);
export type SubagentTaskStatus = z.infer<typeof SubagentTaskStatusSchema>;

/** 一次 Agent 调用派生的子代理身份（ZCode `SubagentIdentity`）。 */
export interface SubagentIdentity {
  agentId: string;
  childSessionId: string;
  /** runner 定下的输出文件位置；冷恢复按它找，不按当前存储配置推算。 */
  outputFile: string;
  /** 每次执行的代次，Stop 用它防止停掉恢复后的新执行。 */
  executionId: string;
}

/** 后台任务快照（ZCode `SubagentTaskSnapshot` 的 UI-relevant 子集）。 */
export interface SubagentTaskSnapshot {
  taskId: string;
  executionId: string;
  agentId: string;
  agentType: string;
  description: string;
  status: SubagentTaskStatus;
  startedAt: string;
  completedAt?: string;
  childSessionId?: string;
  parentToolCallId?: string;
  outputFile?: string;
  /** 最终报告文本（终态时填）。 */
  result?: string;
  error?: string;
}

/** 子代理启动请求（ZCode `SubagentRunRequest` 的 Vela 子集）。 */
export interface SubagentRunRequest {
  /** 父会话 id（权限/事件归属）。 */
  parentSessionId: string;
  /** 本次 Agent 工具调用 id，用于把完成通知回写到父会话的那条工具行。 */
  parentToolCallId: string;
  agentType: string;
  description: string;
  prompt: string;
  /** 子进程文件操作的根目录（父会话所属项目根）。 */
  workingDirectory: string;
  /** 执行开始前父会话可用的工具名——子代理工具池据此收敛（剔除 Agent/plan 工具）。 */
  parentToolNames: readonly string[];
  /** 父会话权限模式，子代理默认继承（不强制 yolo）。 */
  permissionMode: "build" | "guarded" | "yolo";
}

/** 启动选项（ZCode `SubagentRunOptions`）。 */
export interface SubagentRunOptions {
  /** 父 turn 的取消信号；前台执行时转发为子执行取消。 */
  signal?: AbortSignal;
  /** child session 就绪时同步回报身份（早于 launch 返回）。 */
  onChildSessionReady?: (identity: SubagentIdentity) => void;
}

/** 停止选项（ZCode `SubagentStopOptions`）。 */
export interface SubagentStopOptions {
  /** 只允许停止自己观察到的执行代次。 */
  expectedExecutionId?: string;
  /** 谁在停：模型 TaskStop / 用户 App 停止 / 系统路径。 */
  initiator?: "user" | "model";
}

/** 完成通知注入父会话的载荷（Vela 对位 ZCode `formatLocalAgentTaskNotification` 的输入）。 */
export interface SubagentCompletionNotification {
  taskId: string;
  /** 通知回投的目标父会话（ZCode 的 runtime 按父实例隔离；Vela runtime 是全局键控，需要显式给出）。 */
  parentSessionId: string;
  toolUseId: string;
  status: "completed" | "failed" | "killed";
  /** 给模型看的文本（含 `<task-notification>` XML，由 format 构造）。 */
  text: string;
  /** 结构化结果（供 UI  hover / 状态回写，不靠解析文本）。 */
  result?: SubagentTaskSnapshot;
}

/** 子代理端口（agent-core 声明，services 实现；对应 ZCode `SubagentPort` 核心）。 */
export interface SubagentPort {
  /** 启动一个后台子代理，立即返回（不等待跑完）。 */
  start(
    request: SubagentRunRequest,
    options?: SubagentRunOptions,
  ): Promise<SubagentIdentity>;
  /** 查询任务快照（UI 状态与完成通知去重）。 */
  getTask(taskId: string): Promise<SubagentTaskSnapshot | undefined>;
  /** 等待任务终态（ chiefly 供测试与内部对账；正常完成走通知回调）。 */
  waitForTask(
    taskId: string,
    options?: { signal?: AbortSignal },
  ): Promise<SubagentTaskSnapshot | undefined>;
  /** 停止一个后台子代理（带发起者）。 */
  stopTask(taskId: string, options?: SubagentStopOptions): Promise<SubagentTaskSnapshot | undefined>;
  /** 注册完成通知回调：子代理终态时把通知注入父会话。返回反注册函数。 */
  onCompletion(
    listener: (notification: SubagentCompletionNotification) => void,
  ): () => void;
  /** 关闭：取消所有在跑的子代理，等真实清理完成。 */
  close(): Promise<void>;
}
