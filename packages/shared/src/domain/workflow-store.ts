import type {
  WorkflowDefinition,
  WorkflowEvent,
  WorkflowGraphRecord,
  WorkflowKind,
  WorkflowRunSnapshot,
  WorkflowRunStatus,
} from "./workflow.js";

/**
 * workflow 存储端口与 RPC 结果类型（自 `workflow.ts` 拆出，行数上限）。
 *
 * 放 shared 而不是 agent-core：Vela 的 IWorkflowService 是 RPC 服务，
 * 契约文件只能引用 @vela/shared 与 @vela/rpc；agent-core 从这里 re-export
 * WorkflowCommandResult，内部模块的 `./types.js` 导入不受影响。
 */

/** workflow 命令结果（照 ZCode `core/src/workflow/expert/types.ts` 同名类型）。 */
export interface WorkflowCommandResult {
  reportPath?: string;
  response: string;
  runId?: string;
  snapshot?: WorkflowRunSnapshot;
  status?: WorkflowRunStatus;
  /** Vela 无 trace 基础设施，该字段保留形状但不会被赋值。 */
  traceId?: string;
}

export interface WorkflowRunListItem {
  completedAt?: string;
  createdAt: string;
  cwd: string;
  kind: WorkflowKind;
  runId: string;
  status: WorkflowRunStatus;
  task: string;
  updatedAt: string;
}

export interface WorkflowStorePort {
  appendEvent(
    event: WorkflowEvent,
    options?: { signal?: AbortSignal },
  ): Promise<void>;
  appendGraphRecord(
    runId: string,
    record: WorkflowGraphRecord,
    options?: { signal?: AbortSignal },
  ): Promise<void>;
  listRuns(
    options?: { cwd?: string; kind?: WorkflowKind; limit?: number },
    signalOptions?: { signal?: AbortSignal },
  ): Promise<WorkflowRunListItem[]>;
  readEvents(
    runId: string,
    options?: { signal?: AbortSignal },
  ): Promise<WorkflowEvent[]>;
  readLatestRun(
    options?: { cwd?: string; kind?: WorkflowKind },
    signalOptions?: { signal?: AbortSignal },
  ): Promise<WorkflowRunSnapshot | null>;
  readRun(
    runId: string,
    options?: { signal?: AbortSignal },
  ): Promise<WorkflowRunSnapshot | null>;
  writeArtifact(
    runId: string,
    relativePath: string,
    content: string,
    options?: { signal?: AbortSignal },
  ): Promise<{ path: string; relativePath: string }>;
  writeReport(
    runId: string,
    content: string,
    options?: { signal?: AbortSignal },
  ): Promise<{ path: string; relativePath: string }>;
  writeSnapshot(
    snapshot: WorkflowRunSnapshot,
    options?: { signal?: AbortSignal },
  ): Promise<void>;
}

export interface WorkflowDefinitionStorePort {
  listDefinitions(options?: {
    signal?: AbortSignal;
  }): Promise<WorkflowDefinition[]>;
  readDefinition(
    definitionId: string,
    options?: { signal?: AbortSignal },
  ): Promise<WorkflowDefinition | null>;
}
