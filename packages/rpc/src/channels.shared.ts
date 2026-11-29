import type { CancellationToken, Event } from "./foundation.js";

/**
 * Layer 3 的通道契约。
 *
 * 对齐 ZCode `packages/rpc/src/channels.shared.ts`。
 *
 * **动词表照搬，传输替换**：ZCode 的二进制通道用
 * `RequestType.Promise / PromiseCancel / EventListen / EventDispose` 与
 * `ResponseType.Initialize / PromiseSuccess / PromiseError / EventFire / EventError`。
 * Vela 的产品要求是 JSON-RPC 2.0，因此这些动词成为 JSON-RPC 的 `method`，
 * 而 `(channelName, command)` 是载荷——这正是 ZCode 的请求结构。
 */

export interface IChannel {
  call<T>(command: string, arg?: unknown, cancellationToken?: CancellationToken): Promise<T>;
  listen<T>(event: string, arg?: unknown): Event<T>;
}

export interface IServerChannel<TContext = string> {
  call<T>(
    ctx: TContext,
    command: string,
    arg?: unknown,
    cancellationToken?: CancellationToken,
  ): Promise<T>;
  listen<T>(ctx: TContext, event: string, arg?: unknown): Event<T>;
}

export interface IChannelServer<TContext = string> {
  registerChannel(channelName: string, channel: IServerChannel<TContext>): void;
  ready?(): void;
}

export interface IChannelClient {
  getChannel<T extends IChannel>(channelName: string): T;
}

/**
 * JSON-RPC method 名 → 通道动词。
 *
 * 全部带 `rpc.` 前缀，与业务方法名（`project.list` 之类）在同一个命名空间里
 * 不会撞车。前缀也明确标示"这一层是 RPC 框架自己的，不是业务"。
 */
export const RpcVerbs = {
  /** ZCode RequestType.Promise —— 一次请求，有返回值。 */
  Call: "rpc.call",
  /** ZCode RequestType.PromiseCancel —— 调用方取消。 */
  Cancel: "rpc.cancel",
  /** ZCode RequestType.EventListen —— 建立事件订阅。 */
  Listen: "rpc.listen",
  /** ZCode RequestType.EventDispose —— 释放事件订阅。 */
  Dispose: "rpc.dispose",
  /** ZCode ResponseType.EventFire —— 服务端 → 客户端的事件推送（通知）。 */
  Event: "rpc.event",
  /** 订阅建立失败的推送（通知）。ZCode 用 ResponseType.EventError。 */
  EventError: "rpc.eventError",
  /**
   * ZCode ResponseType.Initialize —— 服务端注册完所有频道后的一次性通知。
   * 客户端在收到它之前把 call/listen 入队（ZCode `whenInitialized` 同语义），
   * 消灭"请求早于服务注册"的启动竞态。
   */
  Ready: "rpc.ready",
} as const;

export type RpcVerb = (typeof RpcVerbs)[keyof typeof RpcVerbs];

/** `rpc.call` 的载荷。 */
export interface CallRequest {
  channel: string;
  command: string;
  arg?: unknown;
}

/**
 * `rpc.listen` 的载荷。
 *
 * `subscriptionId` 由**客户端**分配（照 ZCode 的 `lastRequestId` 递增），
 * 服务端只回显。这样客户端可以先挂好 handler 再发请求，
 * 不存在"回包先到、handler 还没建"的窗口。
 */
export interface ListenRequest {
  channel: string;
  event: string;
  arg?: unknown;
  subscriptionId: string;
}

/** `rpc.event` 的载荷。 */
export interface EventEnvelope {
  subscriptionId: string;
  data: unknown;
}
