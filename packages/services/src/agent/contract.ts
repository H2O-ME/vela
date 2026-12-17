import { ServiceChannels } from "@vela/shared";
import type {
  ApprovalInboxSnapshot,
  BackgroundBashOutput,
  BackgroundWorkTarget,
  ListSessionSubagentsQuery,
  ListSessionSubagentsResult,
  ChatAttachmentRef,
  ConversationFrame,
  ExternalReadScope,
  GoalAction,
  GoalResult,
  PermissionOptionId,
  PermissionDecision,
  PermissionUpdate,
  RequestedDelivery,
} from "@vela/shared";
import type { Event } from "@vela/rpc";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * Agent 服务契约。
 *
 * 布局照 ZCode `packages/services/src/zcode-agent/zcodeAgent.ts`：
 * interface 与同名 const 同文件。
 *
 * **与上一版的根本差异：会话增量走 `Event<T>`，不走 notification。**
 *
 * ZCode 的流式接口是 `onDynamicSessionEvent(params): Event<ZCodeAgentServiceEvent>`，
 * 由 `ProxyChannel` 映射成 RPC 的 `listen`：
 *
 * - 只有真正有人订阅时才建立订阅（`Emitter.onWillAddFirstListener`）
 * - 最后一个监听器离开时自动释放（`onDidRemoveLastListener`）
 * - 事件在订阅前发生不会丢（`ProxyChannel` 的 `bufferEvent`）
 *
 * 用 JSON-RPC notification 推流做不到这三点：没有订阅生命周期，
 * 服务端无法知道该不该推送，也没法在无人监听时停下。
 */
export interface IAgentService {
  /** All projects, subscription starts with the current list. */
  onDynamicApprovalInbox(params: Record<string, never>): Event<ApprovalInboxSnapshot>;

  /**
   * 订阅会话增量。
   *
   * `params.sessionId` 由 `ProxyChannel` 的动态事件映射传入，
   * 返回的 `Event` 在第一个监听器加入时才向 Host 发 `rpc.listen`。
   */
  onDynamicSessionEvent(params: {
    sessionId: string;
    fromSeq?: number;
  }): Event<ConversationFrame>;

  /**
   * 发送一条用户输入。
   *
   * 回复表示 Host 已接纳输入。自定义命令等待展开和入队，普通输入不等待模型。
   * 不生成消息行的控制命令通过回执返回结果，失败交给发送方恢复草稿。
   *
   * 运行中提交不会报错：Host 按 `inputRouting` 入队（ZCode 同义），
   * turn 结束后自动续跑。客户端不必先判断 `control.canStop`。
   *
   * `requestedDelivery` 是显式覆盖（ZCode `sendText.requestedDelivery`，
   * Desktop Ctrl/Cmd+Enter 只覆盖本次提交）：`startNow` 抢占当前 turn
   * 立即发送（队列保留），`queue` 强制入队；缺省按权威路由。
   */
  send(input: {
    sessionId: string;
    text: string;
    requestedDelivery?: RequestedDelivery;
    modelSelection?: import("@vela/shared").ModelSelection;
    /** 已由 attachment.put 落盘的附件引用（图片 / 文本文件）。 */
    attachments?: ChatAttachmentRef[];
  }): Promise<import("@vela/shared").AgentSendResult>;
  cancel(input: { sessionId: string }): Promise<{ ok: true }>;
  /** 手动压缩上下文（`/compact`）；历史不足时 compacted=false，不视为错误。 */
  compact(input: { sessionId: string }): Promise<{ compacted: boolean }>;
  /**
   * 目标管理（`/goal`，照 ZCode `session/goal`）。
   *
   * 除 `pause` 外运行中拒绝（`goal.active-turn`）；会续跑的动作先做模型
   * 准入才写状态，准入失败抛 `goal.model-unavailable` 且目标不变。
   * 返回 `response` 播报 + `startedTurn` 是否已拉起续跑（验证在后台进行）。
   */
  goal(input: {
    sessionId: string;
    action: GoalAction;
    objective?: string;
  }): Promise<GoalResult>;
  /** 删除一条队列项（ZCode `deleteQueueItem`）。 */
  removeQueued(input: {
    sessionId: string;
    queueItemId: string;
  }): Promise<{ ok: true }>;
  /** 原地替换队列项文本（ZCode `editQueueItem`；单窗口无编辑锁）。 */
  editQueued(input: {
    sessionId: string;
    queueItemId: string;
    text: string;
  }): Promise<{ ok: true }>;
  /** 重排队列项（ZCode `reorderQueueItem`：插到 beforeQueueItemId 之前，null=队尾）。 */
  reorderQueued(input: {
    sessionId: string;
    queueItemId: string;
    beforeQueueItemId: string | null;
  }): Promise<{ ok: true }>;
  /** 立即发送队列项（ZCode `sendQueuedNow`：停止当前 turn 并消费该项）。 */
  sendQueuedNow(input: {
    sessionId: string;
    queueItemId: string;
  }): Promise<{ ok: true }>;
  /** 恢复 / 暂停自动续跑（ZCode `setAutoDrain`）。idle 时恢复会立即消费队首。 */
  setAutoDrain(input: {
    sessionId: string;
    autoDrain: boolean;
  }): Promise<{ ok: true }>;
  /**
   * 停止一个后台子智能体（ZCode `stopSubagent` 命令）。
   *
   * 参数取自会话投影 `subagents.running[].stopControl`，原样带回：
   * - `taskId` = runner 的 agentId；
   * - `executionId` = 那次执行的代次。迟到的停止（UI 按旧投影点击）必须被
   *   runner 拒绝，否则会停掉同一 taskId 恢复后的新执行。
   *
   * 返回 `stopped: false` 表示代次已过期 / 任务不存在 / 已结束——
   * UI 不应把这种情况渲染成"已停止"。
   */
  stopSubagent(input: {
    sessionId: string;
    taskId: string;
    executionId: string;
  }): Promise<{ stopped: boolean }>;
  listSessionSubagents(input: ListSessionSubagentsQuery): Promise<ListSessionSubagentsResult>;
  readBackgroundBashOutput(input: BackgroundWorkTarget): Promise<BackgroundBashOutput>;
  cancelBackgroundWork(input: BackgroundWorkTarget): Promise<{ stopped: boolean }>;
  listExternalReadGrants(input: { sessionId: string }): Promise<ExternalReadScope[]>;
  revokeExternalReadGrant(input: { sessionId: string; scope: ExternalReadScope }): Promise<{ ok: true }>;
  respondPermission(input: {
    sessionId: string;
    /**
     * 挂起交互 id（= 快照 `pendingInteractions[].interactionId`）。
     * 权限请求不再走 Host → renderer 的一次性 RPC 请求，因此客户端是从状态里
     * 拿到这个 id，而不是从请求回调里。
     */
    interactionId: string;
    decision: PermissionDecision;
    optionId?: PermissionOptionId;
    /**
     * 会话级规则更新（例如"本会话始终允许 Write"）。
     * 形状照 ZCode `PermissionUpdate`；当前只消费 `behavior: "allow"`。
     */
    sessionPermissionUpdates?: PermissionUpdate[];
  }): Promise<{ ok: true }>;
}

export const IAgentService = createServiceDescriptor<IAgentService>(
  ServiceChannels.Agent,
);
