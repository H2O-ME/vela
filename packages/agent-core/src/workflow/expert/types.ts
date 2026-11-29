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

export interface WorkflowCommandResult {
  reportPath?: string;
  response: string;
  runId?: string;
  snapshot?: WorkflowRunSnapshot;
  status?: WorkflowRunStatus;
  traceId?: string;
}

export interface WorkflowPhaseRunResult {
  response: string;
  snapshot: WorkflowRunSnapshot;
}
