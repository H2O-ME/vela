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
/** 未知频道挂起的上限。照 ZCode `channelServer.ts` 的 `timeoutDelay = 1000`。 */
const UNKNOWN_CHANNEL_TIMEOUT_MS = 1_000;

interface DeferredRequest<TContext> {
  resume(channel: IServerChannel<TContext>): void;
  reject(error: Error): void;
}

export class ChannelServer<TContext = string> implements IChannelServer<TContext>, IDisposable {
  private readonly peer: RpcPeer;
  private readonly ctx: TContext;
  private readonly channels = new Map<string, IServerChannel<TContext>>();
  private readonly subscriptions = new Map<string, IDisposable>();
  /** 频道尚未注册时挂起的调用，按频道名分组；注册后回放。 */
  private readonly deferred = new Map<string, Array<DeferredRequest<TContext>>>();
  /** peer 关闭时自动释放订阅；否则断线的窗口会一直在 Host 侧保留事件监听。 */
  private readonly peerCloseSubscription: IDisposable;
  private disposed = false;

  constructor(peer: RpcPeer, ctx: TContext) {
    this.peer = peer;
    this.ctx = ctx;
    this.peerCloseSubscription = peer.onDidClose(() => this.dispose());

    this.peer.register(RpcVerbs.Call, async (params, signal) =>
      this.handleCall(params as CallRequest, signal),
    );
    this.peer.register(RpcVerbs.Listen, async (params, signal) =>
      this.handleListen(params as ListenRequest, signal),
    );
    this.peer.register(RpcVerbs.Dispose, async (params) =>
      this.handleDispose(params as { subscriptionId: string }),
    );
  }

  registerChannel(channelName: string, channel: IServerChannel<TContext>): void {
    // 照 ZCode：重复注册直接覆盖，不抛错。
    // Vela 曾经抛错 —— 那是自造策略：HMR、重新挂载、测试重建 collection
    // 都会因为"频道已存在"而把 Host 启动打断，而覆盖的语义是明确的。
    this.channels.set(channelName, channel);
    // 异步回放：注册期间可能还有后续初始化，立即回放会让新频道在
    // 自身构造完成前收到调用（ZCode 同样用 setTimeout 0）。
    setTimeout(() => this.flushDeferred(channelName), 0);
  }

  /**
   * 服务注册完成（ZCode `ResponseType.Initialize` / `deferInit+ready()`）。
   * Host 在 `exposeOnChannelServer` 全部完成后调用；此后客户端的
   * call/listen 才会真正发出（此前一直在客户端排队）。
   */
  ready(): void {
    this.peer.notify(RpcVerbs.Ready);
  }

  has(channelName: string): boolean {
    return this.channels.has(channelName);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.peerCloseSubscription.dispose();
    for (const subscription of this.subscriptions.values()) {
      subscription.dispose();
    }
    this.subscriptions.clear();
    for (const waiters of this.deferred.values()) {
      for (const waiter of waiters) waiter.reject(new Error("RPC channel server is disposed"));
    }
    this.deferred.clear();
  }

  private async handleCall(request: CallRequest, signal: AbortSignal): Promise<unknown> {
    if (this.disposed) throw new Error("RPC channel server is disposed");

    const channel = this.channels.get(request.channel);
    if (channel) {
      return channel.call(this.ctx, request.command, request.arg, toToken(signal));
    }

    // 未知频道不是"方法不存在"，而是"频道还没注册"：挂起并在注册后回放。
    // 必须有超时 —— 否则频道永远不会注册时，调用方的 Promise 永久悬挂。
    return this.defer(request.channel, signal, (registered) =>
      registered.call(this.ctx, request.command, request.arg, toToken(signal)),
    );
  }

  private async handleListen(request: ListenRequest, signal: AbortSignal): Promise<{ subscriptionId: string }> {
    if (this.disposed) throw new Error("RPC channel server is disposed");

    const channel = this.channels.get(request.channel);
    if (channel) return this.subscriptionFor(channel, request);

    return this.defer(request.channel, signal, (registered) => this.subscriptionFor(registered, request));
  }

  private subscriptionFor(
    channel: IServerChannel<TContext>,
    request: ListenRequest,
  ): { subscriptionId: string } {
    // 订阅 id 由客户端分配（照 ZCode 的 lastRequestId 递增），服务端只回显。
    // 这样客户端可以先把 handler 挂上再发请求，不存在"回包先到、handler 还没建"的窗口。
    const { subscriptionId } = request;
    const event = channel.listen(this.ctx, request.event, request.arg);
    let ended = false;
    const disposable = event(
      (data) => {
        if (!ended) this.peer.notify(RpcVerbs.Event, { subscriptionId, data } satisfies EventEnvelope);
      },
      (error) => {
        if (ended) return;
        ended = true;
        const active = this.subscriptions.get(subscriptionId);
        this.subscriptions.delete(subscriptionId);
        active?.dispose();
        this.peer.notify(RpcVerbs.EventError, {
          subscriptionId, message: error instanceof Error ? error.message : "RPC event failed",
        });
      },
    );

    if (ended) disposable.dispose();
    else this.subscriptions.set(subscriptionId, disposable);
    return { subscriptionId };
  }

  private handleDispose(request: { subscriptionId: string }): { ok: true } {
    if (this.disposed) throw new Error("RPC channel server is disposed");

    const subscription = this.subscriptions.get(request.subscriptionId);
    if (subscription) {
      subscription.dispose();
      this.subscriptions.delete(request.subscriptionId);
    }
    return { ok: true };
  }

  private defer<T>(
    channelName: string,
    signal: AbortSignal,
    run: (channel: IServerChannel<TContext>) => Promise<T> | T,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        waiter.reject(
          new Error(
            "Channel name '" +
              channelName +
              "' timed out after " +
              String(UNKNOWN_CHANNEL_TIMEOUT_MS) +
              "ms",
          ),
        );
      }, UNKNOWN_CHANNEL_TIMEOUT_MS);

      const cleanup = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        const waiters = this.deferred.get(channelName);
        if (!waiters) return;
        const pending = waiters.filter((item) => item !== waiter);
        if (pending.length) this.deferred.set(channelName, pending);
        else this.deferred.delete(channelName);
      };
      const abort = () => waiter.reject(new Error("Cancelled"));
      const waiter: DeferredRequest<TContext> = {
        reject: (error) => { cleanup(); reject(error); },
        resume: (channel) => {
          if (this.disposed || signal.aborted) { abort(); return; }
          cleanup();
          try { resolve(run(channel)); } catch (error) { reject(error); }
        },
      };
      if (signal.aborted) { abort(); return; }
      signal.addEventListener("abort", abort, { once: true });

      const waiters = this.deferred.get(channelName) ?? [];
      waiters.push(waiter);
      this.deferred.set(channelName, waiters);
    });
  }

  private flushDeferred(channelName: string): void {
    if (this.disposed) return;
    const waiters = this.deferred.get(channelName);
    if (!waiters) return;
    this.deferred.delete(channelName);

    const channel = this.channels.get(channelName);
    if (!channel) return;
    for (const waiter of waiters) waiter.resume(channel);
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
