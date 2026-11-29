import type {
  WorkflowDefinition,
  WorkflowEvent,
  WorkflowRunSnapshot,
  WorkflowRunStatus,
  WorkflowStorePort,
} from "@vela/shared";

export interface WorkflowAgentRunInput {
  abortSignal?: AbortSignal;
  activityId: string;
  cwd: string;
  onChildSessionStarted?: (
    event: WorkflowChildSessionStartedEvent,
  ) => void | Promise<void>;
  /**
   * 触发这次 run 的父会话（子 turn 在它所属项目/模型上执行）。
   * 偏离 ZCode：facade 用闭包持有唯一 sessionId，Vela 的 run 可来自
   * 任意会话，parentSessionId 必须随输入传递。
   */
  parentSessionId?: string;
  phase: string;
  prompt: string;
  runId: string;
  task: string;
  workflowKind?: string;
}

export interface WorkflowChildSessionStartedEvent {
  model?: string;
  sessionId: string;
  traceId?: string;
  turnId?: string;
}

export interface WorkflowAgentRunResult {
  model?: string;
  response: string;
  sessionId: string;
  traceId?: string;
  turnId?: string;
}

export interface WorkflowAgentRunner {
  run(input: WorkflowAgentRunInput): Promise<WorkflowAgentRunResult>;
}

export interface WorkflowRuntimeDeps {
  agentRunner: WorkflowAgentRunner;
  createActivityId?: () => string;
  createRunId?: () => string;
  definition?: WorkflowDefinition;
  now?: () => Date;
  onWorkflowEvent?: (event: WorkflowEvent) => void | Promise<void>;
  store: WorkflowStorePort;
}

export interface WorkflowRunOptions {
  abortSignal?: AbortSignal;
  cwd: string;
  definitionId?: string;
  sessionId?: string;
  task: string;
  workflowKind?: string;
}

export interface WorkflowLookupOptions {
  abortSignal?: AbortSignal;
  cwd: string;
  definitionId?: string;
  runId?: string;
  workflowKind?: string;
}

export interface WorkflowRetryOptions extends WorkflowLookupOptions {
  activityId?: string;
  nodeId?: string;
  phase?: string;
}

export interface WorkflowListOptions {
  abortSignal?: AbortSignal;
  cwd: string;
  definitionId?: string;
  limit?: number;
  workflowKind?: string;
}

export interface WorkflowEventsOptions {
  abortSignal?: AbortSignal;
  limit?: number;
  runId: string;
}

// WorkflowCommandResult 定义在 @vela/shared（IWorkflowService 的 RPC 契约
// 只能引用 shared；这里 re-export 保持 ./types.js 内部导入不变）。
export type { WorkflowCommandResult } from "@vela/shared";

export interface WorkflowPhaseRunResult {
  response: string;
  snapshot: WorkflowRunSnapshot;
}
