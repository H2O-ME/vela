import type { RpcPeer } from "./peer.js";
import {
  RpcVerbs,
  type CallRequest,
  type EventEnvelope,
  type IChannelServer,
  type IServerChannel,
  type ListenRequest,
} from "./channels.shared.js";
import { toDisposable, type IDisposable } from "./foundation.js";

/**
 * ChannelServer：把 `IServerChannel` 挂到 RPC 上。
 *
 * 对齐 ZCode `packages/rpc/src/channelServer.ts` 的请求结构：
 * **固定动词表 + (channelName, command) 作载荷**，而不是"一个频道方法一个线上 method"。
 *
 * ZCode 的动词来自 VS Code 派生协议（`RequestType.Promise / PromiseCancel /
 * EventListen / EventDispose`；`ResponseType.EventFire / EventError`）。
 * Vela 的产品要求是 JSON-RPC 2.0，因此这些动词成为 JSON-RPC 的 `method`，
 * `(channel, command)` 落在 `params` 里——请求结构与 ZCode 一致，只是信封不同。
 *
 * 三个收益与 ZCode 相同：
 * 1. 加服务不需要动 RPC 层，频道数与线上方法数解耦。
 * 2. `registerChannel` 可以晚于调用到达（先挂起、注册后回放）。
 * 3. 事件走 `listen`，`Emitter` 的懒订阅才能真正生效。
 */
export class ChannelServer<TContext = string> implements IChannelServer<TContext>, IDisposable {
  private readonly peer: RpcPeer;
  private readonly ctx: TContext;
  private readonly channels = new Map<string, IServerChannel<TContext>>();
  private readonly subscriptions = new Map<string, IDisposable>();
  /** 频道尚未注册时挂起的调用，按频道名分组；注册后回放。 */
  private readonly deferred = new Map<string, Array<(channel: IServerChannel<TContext>) => void>>();
  private disposed = false;

  constructor(peer: RpcPeer, ctx: TContext) {
    this.peer = peer;
    this.ctx = ctx;

    this.peer.register(RpcVerbs.Call, async (params, signal) =>
      this.handleCall(params as CallRequest, signal),
    );
    this.peer.register(RpcVerbs.Listen, async (params) =>
      this.handleListen(params as ListenRequest),
    );
    this.peer.register(RpcVerbs.Dispose, async (params) =>
      this.handleDispose(params as { subscriptionId: string }),
    );
  }

  registerChannel(channelName: string, channel: IServerChannel<TContext>): void {
    if (this.channels.has(channelName)) {
      throw new Error("RPC channel already registered: " + channelName);
    }
    this.channels.set(channelName, channel);

    // ZCode 的 collectPendingRequest/flushPendingRequests 同一个目的：
    // 频道可能在客户端已发出请求之后才注册。这里回放挂起的调用，
    // 避免"注册晚一步就永久 method not found"。
    const waiters = this.deferred.get(channelName);
    if (waiters) {
      this.deferred.delete(channelName);
      for (const resume of waiters) resume(channel);
    }
  }

  has(channelName: string): boolean {
    return this.channels.has(channelName);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const subscription of this.subscriptions.values()) {
      subscription.dispose();
    }
    this.subscriptions.clear();
    this.deferred.clear();
  }

  private handleCall(request: CallRequest, signal: AbortSignal): Promise<unknown> {
    const channel = this.channels.get(request.channel);
    if (channel) {
      return channel.call(this.ctx, request.command, request.arg, toToken(signal));
    }

    // 未知频道不是"方法不存在"，而是"频道还没注册"。挂起请求本身，
    // 不返回占位错误，也不发明兜底超时——超时策略属于调用方。
    return new Promise<unknown>((resolve, reject) => {
      const pending = this.deferred.get(request.channel) ?? [];
      pending.push((registered: IServerChannel<TContext>) => {
        registered
          .call(this.ctx, request.command, request.arg, toToken(signal))
          .then(resolve, reject);
      });
      this.deferred.set(request.channel, pending);
    });
  }

  private handleListen(request: ListenRequest): { subscriptionId: string } {
    const channel = this.channels.get(request.channel);
    if (!channel) {
      throw new Error("RPC channel not registered: " + request.channel);
    }

    // 订阅 id 由客户端分配（照 ZCode 的 lastRequestId 递增），服务端只回显。
    // 这样客户端可以先把 handler 挂上再发请求，不存在"回包先到、handler 还没建"的窗口。
    const { subscriptionId } = request;
    const event = channel.listen(this.ctx, request.event, request.arg);
    const disposable = event((data) => {
      this.peer.notify(RpcVerbs.Event, { subscriptionId, data } satisfies EventEnvelope);
    });

    this.subscriptions.set(subscriptionId, disposable);
    return { subscriptionId };
  }

  private handleDispose(request: { subscriptionId: string }): { ok: true } {
    const subscription = this.subscriptions.get(request.subscriptionId);
    if (subscription) {
      subscription.dispose();
      this.subscriptions.delete(request.subscriptionId);
    }
    return { ok: true };
  }
}

/**
 * AbortSignal → CancellationToken 的适配。
 *
 * ZCode 每个请求建一个 CancellationTokenSource，`PromiseCancel` 到达时 cancel。
 * Vela 用 AbortSignal 承担同一角色，语义一一对应。
 */
function toToken(signal: AbortSignal): {
  readonly isCancellationRequested: boolean;
  readonly onCancellationRequested: (listener: () => void) => IDisposable;
} {
  return {
    get isCancellationRequested() {
      return signal.aborted;
    },
    onCancellationRequested: (listener: () => void) => {
      if (signal.aborted) {
        listener();
        return toDisposable(() => {});
      }
      signal.addEventListener("abort", listener, { once: true });
      return toDisposable(() => signal.removeEventListener("abort", listener));
    },
  };
}
