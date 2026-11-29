import {
  ExpertWorkflowRuntime,
  type WorkflowAgentRunner,
} from "@vela/agent-core";
import {
  type WorkflowCommandResult,
  type WorkflowEvent,
  type WorkflowRunListItem,
  type WorkflowStorePort,
} from "@vela/shared";
import { Emitter, type Event } from "@vela/rpc";
import { IWorkflowService } from "./contract.js";

/**
 * workflow 服务（expert 线宿主，对位 ZCode `bootstrap/src/app/workflow-facade.ts`
 * + `workflow-methods.ts`）。
 *
 * 结构照 ZCode facade：
 * - NodeWorkflowStore 持久化（文件 JSONL，由 Host 构造注入）；
 * - ExpertWorkflowRuntime 按 definition 缓存——Vela 只有内置 expert 定义且
 *   未开放自定义定义入口，缓存键退化为单实例（ZCode 的
 *   NodeWorkflowDefinitionStore 暂不接线）；
 * - agentRunner 由 Host 注入：子会话 turn 依赖 SessionRuntime，
 *   workflow 服务不认识运行时具体实现（分层约束）。
 */
export class WorkflowService implements IWorkflowService {
  private readonly emitter: Emitter<WorkflowEvent>;
  private readonly resolveParentCwd: (sessionId: string) => string | null;
  private readonly runtime: ExpertWorkflowRuntime;
  private readonly store: WorkflowStorePort;

  constructor(options: {
    agentRunner: WorkflowAgentRunner;
    /** 父会话 → 项目根路径；会话不存在时返回 null（start 前置校验用）。 */
    resolveParentCwd(sessionId: string): string | null;
    store: WorkflowStorePort;
  }) {
    this.resolveParentCwd = options.resolveParentCwd;
    this.store = options.store;
    this.emitter = new Emitter<WorkflowEvent>();
    // ZCode 把 onWorkflowEvent 接到 appOptions；这里接到 RPC 事件流，
    // renderer 订阅 onDynamicWorkflowEvent 才能不靠轮询渲染进度。
    this.runtime = new ExpertWorkflowRuntime({
      agentRunner: options.agentRunner,
      onWorkflowEvent: (event) => {
        this.emitter.fire(event);
      },
      store: options.store,
    });
  }

  async start(input: {
    sessionId: string;
    task: string;
  }): Promise<WorkflowCommandResult> {
    const cwd = this.resolveParentCwd(input.sessionId);
    if (!cwd) throw new Error("session.not-found");
    // ZCode runExpertWorkflowBackground 启动前 switchWorkflowToYolo；
    // Vela 的权限模式是子会话属性（子 turn 创建时直接落库 yolo），这里无需切换。
    return await this.runtime.startBackground({
      cwd,
      sessionId: input.sessionId,
      task: input.task,
    });
  }

  async status(input: {
    runId?: string;
  }): Promise<WorkflowCommandResult | null> {
    const snapshot = await this.resolveSnapshot(input.runId);
    if (!snapshot) return null;
    return {
      reportPath: snapshot.reportPath,
      response: snapshot.pauseReason ?? snapshot.status,
      runId: snapshot.runId,
      snapshot,
      status: snapshot.status,
    };
  }

  async resume(input: { runId?: string }): Promise<WorkflowCommandResult> {
    const snapshot = await this.resolveSnapshot(input.runId);
    if (!snapshot) throw new Error("workflow.run-not-found");
    return await this.runtime.resume({
      cwd: snapshot.cwd,
      runId: snapshot.runId,
    });
  }

  async retry(input: { runId?: string }): Promise<WorkflowCommandResult> {
    const snapshot = await this.resolveSnapshot(input.runId);
    if (!snapshot) throw new Error("workflow.run-not-found");
    return await this.runtime.retry({
      cwd: snapshot.cwd,
      runId: snapshot.runId,
    });
  }

  async cancel(input: { runId?: string }): Promise<WorkflowCommandResult> {
    const snapshot = await this.resolveSnapshot(input.runId);
    if (!snapshot) throw new Error("workflow.run-not-found");
    return await this.runtime.cancel({
      cwd: snapshot.cwd,
      runId: snapshot.runId,
    });
  }

  async list(input?: { limit?: number }): Promise<WorkflowRunListItem[]> {
    // Vela 的列表不按 cwd 过滤（单窗口全局视图）；ZCode 永远带
    // workingDirectory，因为它面向 CLI 单工作区。
    return await this.store.listRuns({ limit: input?.limit });
  }

  async readEvents(input: {
    runId: string;
    limit?: number;
  }): Promise<WorkflowEvent[]> {
    return await this.runtime.events({
      limit: input.limit,
      runId: input.runId,
    });
  }

  /** RPC 动态事件（ProxyChannel 映射为 rpc.listen）。 */
  onDynamicWorkflowEvent(): Event<WorkflowEvent> {
    return this.emitter.event;
  }

  dispose(): void {
    this.emitter.dispose();
  }

  /**
   * runId 缺省时取最近一次 run（Vela 单窗口简化：ZCode 永远按
   * workingDirectory 过滤，这里列表不带 cwd 过滤，latest 即全局最近）。
   */
  private async resolveSnapshot(runId?: string) {
    if (runId) return await this.store.readRun(runId);
    return await this.store.readLatestRun({});
  }
}
