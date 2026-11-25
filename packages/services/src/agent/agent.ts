import type { ConversationFrame, PermissionDecision } from "@vela/shared";
import type { Event } from "@vela/rpc";
import type { IAgentService } from "#src/agent/contract.js";
import type { SessionRuntime } from "#src/session-runtime.js";
import type { SessionRepository } from "#src/session-repository.js";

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
 * - 订阅前已发生的帧由 `ProxyChannel` 的 `bufferEvent` 保留（每个事件一个缓冲），
 *   客户端不必"先拉快照再订阅"来避开竞态。
 *
 * `send` 仍是 fire-and-forget：界面必须立刻显示用户输入。但前置校验
 * （模型未配置 / 会话忙 / 项目不存在）同步抛出——否则用户点发送毫无反应。
 */
export class AgentService implements IAgentService {
  /**
   * 按 sessionId 缓存事件。
   *
   * 缓存而不是每次调用都新建：`onDynamicSessionEvent` 可能被多个组件分别调用，
   * 它们必须订阅到**同一个**帧源，否则同一帧会被多路重复投递。
   * `Event` 本身是惰性的（`ProxyChannel` 与 `Emitter` 都只在有人监听时才动），
   * 所以缓存不会带来空转。
   */
  private readonly sessionEvents = new Map<string, Event<ConversationFrame>>();

  constructor(
    private readonly runtime: SessionRuntime,
    private readonly sessions: SessionRepository,
  ) {}

  onDynamicSessionEvent(params: {
    sessionId: string;
    fromSeq?: number;
  }): Event<ConversationFrame> {
    // fromSeq 当前未使用：订阅一定给全量快照。
    // 保留字段是为了未来实现"只补发缺失区间"，届时客户端不必改调用形状。
    void params.fromSeq;

    let event = this.sessionEvents.get(params.sessionId);
    if (!event) {
      event = this.runtime.onDidEmitFrame(params.sessionId);
      this.sessionEvents.set(params.sessionId, event);
    }
    return event;
  }

  async send(input: { sessionId: string; text: string }): Promise<{ ok: true }> {
    // 前置校验同步抛出：这是 fire-and-forget 方法唯一能让调用方察觉失败的时机。
    this.runtime.assertCanSend(input.sessionId);
    void this.runtime.send(input.sessionId, input.text).catch((error: unknown) => {
      console.error("[vela-host] turn failed", error);
    });
    return { ok: true } as const;
  }

  cancel(input: { sessionId: string }): Promise<{ ok: true }> {
    this.runtime.cancel(input.sessionId);
    return Promise.resolve({ ok: true } as const);
  }

  respondPermission(input: {
    sessionId: string;
    requestId: string;
    decision: PermissionDecision;
  }): Promise<{ ok: true }> {
    this.runtime.respondPermission(input.requestId, input.decision);
    return Promise.resolve({ ok: true } as const);
  }

  /** 供 Host 在删除会话前调用，确保运行中的 turn 已停止。 */
  prepareRemove(sessionId: string): void {
    this.runtime.cancel(sessionId);
    void this.sessions;
  }
}
