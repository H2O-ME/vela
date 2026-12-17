import type {
  ApprovalInboxSnapshot,
  BackgroundWorkTarget,
  ListSessionSubagentsQuery,
  ChatAttachmentRef,
  ConversationFrame,
  ExternalReadScope,
  PermissionOptionId,
  PermissionDecision,
  PermissionUpdate,
  RequestedDelivery,
} from "@vela/shared";
import type { Event } from "@vela/rpc";
import type { IAgentService } from "#src/agent/contract.js";
import type { SessionRuntime } from "#src/session-runtime.js";

/**
 * AgentService 实现。
 *
 * **对齐 ZCode 的 `IZCodeAgentService`：增值走 `Event<ConversationFrame>`，
 * 不是"subscribe 方法 + notification 推送"。**
 *
 * 这样做的实际差别：
 * - `ProxyChannel.fromService` 看到 `onDynamicSessionEvent` 就把它映射成 `listen`；
 *   客户端 `agentService.onDynamicSessionEvent({sessionId})` 返回一个 `Event`，
 *   订阅与退订由 `Emitter` 的 `onWillAddFirstListener` / `onDidRemoveLastListener`
 *   自动触发 `rpc.listen` / `rpc.dispose`。
 * - 无人监听时不产生任何 RPC 流量，监听器全部离开后 Host 自动释放订阅。
 * - 每次 `listen` 都由 `SessionRuntime.onDidEmitFrame` 先投递一帧全量 snapshot，
 *   客户端不必"先拉快照再订阅"来避开竞态。
 *
 * `send` 仍是 fire-and-forget：界面必须立刻显示用户输入。但前置校验
 * （模型未配置 / 会话忙 / 项目不存在）同步抛出——否则用户点发送毫无反应。
 */
export class AgentService implements IAgentService {
  constructor(private readonly runtime: SessionRuntime) {}

  onDynamicApprovalInbox(): Event<ApprovalInboxSnapshot> {
    return this.runtime.onApprovalInbox;
  }

  onDynamicSessionEvent(params: {
    sessionId: string;
    fromSeq?: number;
  }): Event<ConversationFrame> {
    // fromSeq 当前未使用：订阅一定给全量快照。
    // 保留字段是为了未来实现"只补发缺失区间"，届时客户端不必改调用形状。
    void params.fromSeq;

    // 订阅一个已删除的会话必须立刻失败：否则 listen 成功但永远没有快照，
    // 客户端只能等到首帧超时才发现。同步抛出会被 ChannelServer 转成
    // rpc.listen 的错误回包，客户端 onError 能立即显示重试面板。
    if (!this.runtime.hasSession(params.sessionId))
      throw new Error("session.not-found");

    // 不能按 sessionId 缓存这个 Event：SessionRuntime 在最后一个监听器离开时
    // 会把 emitter 从 `emitters` map 删除，缓存的 Event 仍指向旧 emitter。
    // 之后再订阅只能拿到 subscribe 瞬间的 snapshot，后续 broadcast 找不到
    // map 里的 emitter，增量全部丢失（表现为首轮跑完 UI 不动，再点发送撞
    // session.busy）。每次 listen 都让 runtime 重新解析当前 emitter。
    return this.runtime.onDidEmitFrame(params.sessionId);
  }

  async send(input: {
    sessionId: string;
    text: string;
    requestedDelivery?: RequestedDelivery;
    modelSelection?: import("@vela/shared").ModelSelection;
    attachments?: ChatAttachmentRef[];
  }): Promise<import("@vela/shared").AgentSendResult> {
    // 命令展开与模型准入可能异步失败。只等输入被接纳，不等模型完成整轮。
    const result = await this.runtime.submit(
      input.sessionId,
      input.text,
      input.requestedDelivery,
      input.attachments,
      input.modelSelection,
    );
    return typeof result === "string" ? { ok: true } : result;
  }

  cancel(input: { sessionId: string }): Promise<{ ok: true }> {
    this.runtime.cancel(input.sessionId);
    return Promise.resolve({ ok: true } as const);
  }

  compact(input: { sessionId: string }): Promise<{ compacted: boolean }> {
    return this.runtime.compactNow(input.sessionId);
  }

  goal(input: {
    sessionId: string;
    action: import("@vela/shared").GoalAction;
    objective?: string;
  }): Promise<import("@vela/shared").GoalResult> {
    return this.runtime.goalSession(input);
  }

  removeQueued(input: {
    sessionId: string;
    queueItemId: string;
  }): Promise<{ ok: true }> {
    this.runtime.queue.remove(input.sessionId, input.queueItemId);
    return Promise.resolve({ ok: true } as const);
  }

  async editQueued(input: {
    sessionId: string;
    queueItemId: string;
    text: string;
  }): Promise<{ ok: true }> {
    await this.runtime.editQueued(input.sessionId, input.queueItemId, input.text);
    return Promise.resolve({ ok: true } as const);
  }

  reorderQueued(input: {
    sessionId: string;
    queueItemId: string;
    beforeQueueItemId: string | null;
  }): Promise<{ ok: true }> {
    this.runtime.queue.reorder(
      input.sessionId,
      input.queueItemId,
      input.beforeQueueItemId,
    );
    return Promise.resolve({ ok: true } as const);
  }

  sendQueuedNow(input: {
    sessionId: string;
    queueItemId: string;
  }): Promise<{ ok: true }> {
    // 过期的队列项必须报错：界面按旧快照点按钮时，静默无反应会让用户以为卡住。
    this.runtime.queue.sendNow(input.sessionId, input.queueItemId);
    return Promise.resolve({ ok: true } as const);
  }

  setAutoDrain(input: {
    sessionId: string;
    autoDrain: boolean;
  }): Promise<{ ok: true }> {
    this.runtime.queue.setAutoDrain(input.sessionId, input.autoDrain);
    return Promise.resolve({ ok: true } as const);
  }

  async stopSubagent(input: {
    sessionId: string;
    taskId: string;
    executionId: string;
  }): Promise<{ stopped: boolean }> {
    // sessionId 只做归属说明：runner 按 taskId + executionId 定位执行代次，
    // 不按会话猜（停止是跨会话安全的单点操作，ZCode 同契约）。
    void input.sessionId;
    return this.runtime.stopSubagent(input.taskId, input.executionId);
  }

  async listSessionSubagents(input: ListSessionSubagentsQuery) {
    if (!this.runtime.hasSession(input.sessionId)) throw new Error("session.not-found");
    return this.runtime.subagents.listSessionSubagents(input);
  }

  async readBackgroundBashOutput(input: BackgroundWorkTarget) {
    return this.runtime.backgroundBash.read(input);
  }

  async cancelBackgroundWork(input: BackgroundWorkTarget) {
    return { stopped: this.runtime.backgroundBash.cancel(input) };
  }

  async listExternalReadGrants(input: { sessionId: string }): Promise<ExternalReadScope[]> {
    return this.runtime.externalReads.list(input.sessionId);
  }

  async revokeExternalReadGrant(input: { sessionId: string; scope: ExternalReadScope }): Promise<{ ok: true }> {
    this.runtime.externalReads.revoke(input.sessionId, input.scope);
    return { ok: true };
  }

  respondPermission(input: {
    sessionId: string;
    interactionId: string;
    decision: PermissionDecision;
    optionId?: PermissionOptionId;
    sessionPermissionUpdates?: PermissionUpdate[];
  }): Promise<{ ok: true }> {
    this.runtime.respondPermission(
      input.sessionId,
      input.interactionId,
      input.decision,
      input.sessionPermissionUpdates ?? [],
      input.optionId,
    );
    return Promise.resolve({ ok: true } as const);
  }
}
