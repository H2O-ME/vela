import { ServiceChannels } from "@vela/shared";
import type {
  WorkflowCommandResult,
  WorkflowEvent,
  WorkflowRunListItem,
} from "@vela/shared";
import type { Event } from "@vela/rpc";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * workflow 服务契约（expert 线宿主）。
 *
 * 布局照 ZCode：interface 与同名 const 同文件。
 * ZCode 的对应能力挂在 app facade（`workflow-methods.ts`），不走 RPC——
 * Vela 是桌面 RPC 架构，Host 服务是唯一入口，所以这里是 Vela 的对位物。
 *
 * 与 ZCode facade 的方法对应关系：
 *   start        ← runExpertWorkflowBackground（ZCode 的同步 runExpertWorkflow
 *                  会把 RPC 调用挂住整个工作流时长，桌面端只暴露后台启动，
 *                  进度走事件流 + status）
 *   retry/cancel ← retryWorkflow / stopExpertWorkflow
 *   status/list/readEvents ← workflowStatus / listExpertWorkflows /
 *                             readExpertWorkflowEvents
 */
export interface IWorkflowService {
  /**
   * 启动一次 expert workflow（后台运行，立即返回 running 快照结果）。
   *
   * `sessionId` 是父会话：cwd 取其所属项目根路径，每个节点 = 父会话当前
   * 模型上的一个子会话 turn（ZCode workflowAgentRunner 同职责）。
   */
  start(input: {
    sessionId: string;
    task: string;
  }): Promise<WorkflowCommandResult>;
  /** 按 runId（缺省取最近一次 run）读快照与状态。 */
  status(input: { runId?: string }): Promise<WorkflowCommandResult | null>;
  /** 从 paused/中断快照修复陈旧 active 并续跑（缺省取最近一次 run）。 */
  resume(input: { runId?: string }): Promise<WorkflowCommandResult>;
  /** 从 paused 快照复位失败节点并续跑（缺省取最近一次 run）。 */
  retry(input: { runId?: string }): Promise<WorkflowCommandResult>;
  /** 取消运行中的 run（缺省取最近一次 run）；幂等，终态原样返回。 */
  cancel(input: { runId?: string }): Promise<WorkflowCommandResult>;
  /** run 列表（index.json，按 updatedAt 倒序）。 */
  list(input?: { limit?: number }): Promise<WorkflowRunListItem[]>;
  /** 读取一次 run 的事件日志（JSONL 全量 + 尾部截取）。 */
  readEvents(input: {
    runId: string;
    limit?: number;
  }): Promise<WorkflowEvent[]>;
  /** workflow 事件流：进度渲染的唯一增量通道（ZCode onWorkflowEvent 同职责）。 */
  onDynamicWorkflowEvent(): Event<WorkflowEvent>;
}

export const IWorkflowService = createServiceDescriptor<IWorkflowService>(
  ServiceChannels.Workflow,
);
