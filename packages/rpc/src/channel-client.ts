import type { RpcPeer } from "./peer.js";
import {
  RpcVerbs,
  type CallRequest,
  type EventEnvelope,
  type IChannel,
  type IChannelClient,
  type ListenRequest,
} from "./channels.shared.js";
import {
  Emitter,
  type CancellationToken,
  type Event as EventType,
  type IDisposable,
} from "./foundation.js";

/**
 * ChannelClient：把 RPC 包装成 `IChannel`，供 `ProxyChannel.toService` 消费。
 *
 * 对齐 ZCode `packages/rpc/src/channelClient.ts` 的关键语义：
 *
 * 1. **取消**：`cancellationToken` 触发时以 `Cancelled` 拒绝，并把 AbortSignal
 *    透传给 `peer.call`，让服务端也能停下。
 * 2. **懒订阅**：`listen()` 返回的 `Event` 只在**第一个监听器加入时**才发
 *    `rpc.listen`，**最后一个监听器离开时**发 `rpc.dispose`。这是 ZCode 的核心优化；
 *    少了它，每次属性读取都会在服务端泄漏一个订阅。
 * 3. **订阅失败必须终止该事件**：ZCode 在 `EventError` 时删 handler、释放 emitter
 *    并记录错误，绝不把错误对象塞进正常事件流——否则终端等消费方会把错误当成数据。
 * 4. **dispose 时 fail-closed**：挂起的 Promise 全部拒绝，避免上层 in-flight
 *    去重表永久占用 key。
 */
export class ChannelClient implements IChannelClient, IDisposable {
  private readonly subscriptions = new Map<string, Subscription>();
  private readonly unsubscribers: Array<() => void> = [];
  private readonly calls = new Set<AbortController>();
  private readonly queued = new Set<() => void>();
  private nextSubscriptionId = 1;
  private ready = false;
  private disposed = false;

  constructor(private readonly peer: RpcPeer) {
    this.unsubscribers.push(peer.onNotification(RpcVerbs.Ready, () => {
      this.ready = true;
      for (const start of this.queued) start();
      this.queued.clear();
    }));
    this.unsubscribers.push(peer.onNotification(RpcVerbs.Event, (params) => {
      const envelope = params as EventEnvelope | undefined;
      if (envelope) this.subscriptions.get(envelope.subscriptionId)?.fire(envelope.data);
    }));
    this.unsubscribers.push(peer.onNotification(RpcVerbs.EventError, (params) => {
      const error = params as { subscriptionId: string; message?: string } | undefined;
      if (error) this.subscriptions.get(error.subscriptionId)?.fail(new Error(error.message ?? "RPC event failed"));
    }));
    const closed = peer.onDidClose(() => this.dispose());
    this.unsubscribers.push(() => closed.dispose());
  }

  getChannel<T extends IChannel>(channelName: string): T {
    return {
      call: <TResult>(command: string, arg?: unknown, token?: CancellationToken) =>
        this.call<TResult>({ channel: channelName, command, arg }, token),
      listen: <TEvent>(event: string, arg?: unknown) =>
        this.createEvent<TEvent>(channelName, event, arg),
    } as T;
  }

  private async call<T>(request: CallRequest, token?: CancellationToken): Promise<T> {
    if (this.disposed) throw new Error("ChannelClient is disposed");
    if (token?.isCancellationRequested) throw new Error("Cancelled");
    const controller = new AbortController();
    this.calls.add(controller);
    const cancelled = token?.onCancellationRequested(() => controller.abort());
    try {
      return await this.whenReady(
        () => this.peer.call(RpcVerbs.Call, request, controller.signal) as Promise<T>,
        controller.signal,
      );
    } finally {
      this.calls.delete(controller);
      cancelled?.dispose();
    }
  }

  private whenReady<T>(send: () => Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) return Promise.reject(new Error("Cancelled"));
    if (this.ready) return send();
    return new Promise<T>((resolve, reject) => {
      // 与桌面启动等待端口的时限一致。只限制握手，正常长任务仍由 RpcPeer 管理。
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", cancel);
        this.queued.delete(start);
        reject(new Error("Timed out waiting for RPC ready"));
      }, 30_000);
      const start = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        resolve(send());
      };
      const cancel = () => {
        clearTimeout(timer);
        this.queued.delete(start);
        reject(new Error(this.disposed ? "ChannelClient is disposed" : "Cancelled"));
      };
      this.queued.add(start);
      signal.addEventListener("abort", cancel, { once: true });
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const off of this.unsubscribers.splice(0)) off();
    for (const controller of this.calls) controller.abort();
    for (const subscription of [...this.subscriptions.values()]) {
      subscription.fail(new Error("ChannelClient is disposed"));
    }
    this.queued.clear();
  }

  private createEvent<T>(channel: string, event: string, arg: unknown): EventType<T> {
    let stop: (() => void) | undefined;
    let failure: Error | undefined;
    const errorHandlers = new Set<(error: unknown) => void>();
    const emitter = new Emitter<T>({
      onWillAddFirstListener: () => {
        const id = String(this.nextSubscriptionId++);
        const controller = new AbortController();
        let sent = false;
        // 保留每次订阅的身份。旧 listen 的迟到失败不能终止重新订阅后的事件。
        const close = () => {
          this.subscriptions.delete(id);
          stop = undefined;
          controller.abort();
          if (sent) {
            void this.peer.call(RpcVerbs.Dispose, { subscriptionId: id }).catch(() => {});
          }
        };
        stop = close;
        const subscription: Subscription = {
          fire: (data) => emitter.fire(data as T),
          fail: (error) => {
            if (stop !== close) return;
            close();
            failure = error instanceof Error ? error : new Error(String(error));
            emitter.dispose();
            for (const handler of [...errorHandlers]) {
              try { handler(failure); }
              catch (listenerError) { console.error("RPC subscription error listener failed", listenerError); }
            }
            errorHandlers.clear();
          },
        };
        this.subscriptions.set(id, subscription);
        const request: ListenRequest = { channel, event, arg, subscriptionId: id };
        void this.whenReady(() => {
          sent = true;
          return this.peer.call(RpcVerbs.Listen, request, controller.signal);
        }, controller.signal).catch(subscription.fail);
      },
      onDidRemoveLastListener: () => stop?.(),
    });
    return (listener, onError) => {
      if (failure || this.disposed) {
        onError?.(failure ?? new Error("ChannelClient is disposed"));
        return { dispose() {} };
      }
      if (onError) errorHandlers.add(onError);
      const disposable = emitter.event(listener);
      return {
        dispose() {
          if (onError) errorHandlers.delete(onError);
          disposable.dispose();
        },
      };
    };
  }
}

interface Subscription {
  fire(data: unknown): void;
  fail(error: unknown): void;
}

export type { IDisposable };
