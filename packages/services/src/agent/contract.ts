import { ServiceChannels } from "@vela/shared";
import type { ConversationFrame, PermissionDecision, PermissionUpdate } from "@vela/shared";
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
   * 立即返回（fire-and-forget）：界面必须马上显示用户说了什么，
   * 而不是等整轮执行结束。但**前置校验同步失败**必须抛出，
   * 否则"模型未配置"这类错误会被吞成日志。
   */
  send(input: { sessionId: string; text: string }): Promise<{ ok: true }>;
  cancel(input: { sessionId: string }): Promise<{ ok: true }>;
  respondPermission(input: {
    sessionId: string;
    /**
     * 挂起交互 id（= 快照 `pendingInteractions[].interactionId`）。
     * 权限请求不再走 Host → renderer 的一次性 RPC 请求，因此客户端是从状态里
     * 拿到这个 id，而不是从请求回调里。
     */
    interactionId: string;
    decision: PermissionDecision;
    /**
     * 会话级规则更新（例如"本会话始终允许 Write"）。
     * 形状照 ZCode `PermissionUpdate`；当前只消费 `behavior: "allow"`。
     */
    sessionPermissionUpdates?: PermissionUpdate[];
  }): Promise<{ ok: true }>;
}

export const IAgentService = createServiceDescriptor<IAgentService>(ServiceChannels.Agent);
