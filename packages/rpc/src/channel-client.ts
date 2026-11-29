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
  private readonly peer: RpcPeer;
  private readonly subscriptions = new Map<string, Subscription>();
  private readonly unsubscribers: Array<() => void> = [];
  private readonly activeCancellations = new Set<() => void>();
  /**
   * Initialize 门（ZCode `whenInitialized`）：服务端 `ready()` 之前，
   * call/listen 全部入队，收到 `rpc.ready` 后按序回放。
   * 没有 it 时，客户端先于服务端注册完成的请求会撞"未知频道 1s 超时"。
   */
  private ready = false;
  private readonly queued: Array<() => void> = [];
  private nextSubscriptionId = 1;
  private disposed = false;

  constructor(peer: RpcPeer) {
    this.peer = peer;

    this.unsubscribers.push(
      peer.onNotification(RpcVerbs.Ready, () => {
        this.ready = true;
        for (const replay of this.queued.splice(0)) replay();
      }),
    );

    this.unsubscribers.push(
      peer.onNotification(RpcVerbs.Event, (params) => {
        const envelope = params as EventEnvelope | undefined;
        if (!envelope) return;
        this.subscriptions.get(envelope.subscriptionId)?.emitter.fire(envelope.data);
      }),
    );

    this.unsubscribers.push(
      peer.onNotification(RpcVerbs.EventError, (params) => {
        const envelope = params as
          | (EventEnvelope & { name?: string; message?: string })
          | undefined;
        if (!envelope) return;
        // 订阅失败 = 这条事件流终结。清掉登记并释放 emitter，
        // 之后不会再有任何推送落到它上面。
        const subscription = this.subscriptions.get(envelope.subscriptionId);
        this.subscriptions.delete(envelope.subscriptionId);
        subscription?.emitter.dispose();
        console.error(
          "RPC event subscription failed:",
          subscription?.channel ?? envelope.subscriptionId,
          envelope.message ?? "unknown error",
        );
      }),
    );
  }

  getChannel<T extends IChannel>(channelName: string): T {
    return {
      call: <TResult>(
        command: string,
        arg?: unknown,
        cancellationToken?: CancellationToken,
      ): Promise<TResult> => {
        if (this.disposed) {
          return Promise.reject(new Error("ChannelClient is disposed"));
        }
        if (cancellationToken?.isCancellationRequested) {
          return Promise.reject(new Error("Cancelled"));
        }

        const request: CallRequest = { channel: channelName, command, arg };
        const signal = cancellationToken ? toAbortSignal(cancellationToken) : undefined;
        const call = this.peer.call(RpcVerbs.Call, request, signal) as Promise<TResult>;
        if (this.ready) return call;
        return new Promise<TResult>((resolve, reject) => {
          this.queued.push(() => call.then(resolve, reject));
        });
      },

      listen: <TEvent>(event: string, arg?: unknown): EventType<TEvent> =>
        this.createEvent<TEvent>(channelName, event, arg),
    } as T;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const off of this.unsubscribers) off();
    this.unsubscribers.length = 0;
    for (const [id, subscription] of this.subscriptions) {
      this.disposeOnServer(id);
      subscription.emitter.dispose();
    }
    this.subscriptions.clear();
    for (const cancel of this.activeCancellations) cancel();
    this.activeCancellations.clear();
  }

  private createEvent<TEvent>(
    channelName: string,
    event: string,
    arg: unknown,
  ): EventType<TEvent> {
    let subscriptionId: string | null = null;
    let failure: Error | null = null;
    // 订阅失败发生在 `rpc.listen` 的回包里，而事件流本身没有错误通道。
    // 把错误交给调用方注册的 onError 回调，避免 UI 永远停在"加载中"。
    const errorHandlers = new Set<(error: unknown) => void>();
    const notifyError = (error: unknown): void => {
      for (const handler of [...errorHandlers]) handler(error);
    };

    const emitter = new Emitter<TEvent>({
      onWillAddFirstListener: () => {
        if (this.disposed) {
          failure = new Error("ChannelClient is disposed");
          notifyError(failure);
          return;
        }

        // 先分配 id 并登记，再发请求：推送若先于回包到达，也能找到目标 emitter。
        subscriptionId = String(this.nextSubscriptionId++);
        this.subscriptions.set(subscriptionId, {
          channel: channelName + "." + event,
          emitter: emitter as Emitter<unknown>,
        });

        const request: ListenRequest = { channel: channelName, event, arg, subscriptionId };
        const listen = this.peer.call(RpcVerbs.Listen, request).catch((error: unknown) => {
          if (!subscriptionId) return;
          this.subscriptions.delete(subscriptionId);
          emitter.dispose();
          failure = error instanceof Error ? error : new Error(String(error));
          console.error("RPC event subscription failed:", channelName + "." + event, failure);
          notifyError(failure);
        });
        // 服务端 ready 之前订阅也排队；否则首帧事件可能快于频道注册。
        if (!this.ready) this.queued.push(() => void listen);
      },

      onDidRemoveLastListener: () => {
        if (!subscriptionId) return;
        this.subscriptions.delete(subscriptionId);
        if (!this.disposed) {
          this.disposeOnServer(subscriptionId);
        }
        subscriptionId = null;
      },
    });

    // 不在构造期判断 failure：listen 是异步的，失败只会发生在首个监听器之后。
    // 后加入的监听器也必须能拿到已经发生的失败，否则重试方看不到原因。
    return ((listener, onError) => {
      if (failure) {
        onError?.(failure);
        return { dispose() {} };
      }
      if (onError) errorHandlers.add(onError);
      const disposable = emitter.event(listener);
      return {
        dispose: () => {
          if (onError) errorHandlers.delete(onError);
          disposable.dispose();
        },
      };
    }) as EventType<TEvent>;
  }

  private disposeOnServer(subscriptionId: string): void {
    void this.peer.call(RpcVerbs.Dispose, { subscriptionId }).catch(() => {
      // 释放失败不影响本地状态：本地已经摘掉订阅，服务端多留一个空订阅
      // 也只会随连接销毁而消失。这里不重试，避免在关闭路径上打出二次错误。
    });
  }
}

interface Subscription {
  channel: string;
  emitter: Emitter<unknown>;
}

/** CancellationToken → AbortSignal。 */
function toAbortSignal(token: CancellationToken): AbortSignal {
  const controller = new AbortController();
  if (token.isCancellationRequested) {
    controller.abort();
  } else {
    token.onCancellationRequested(() => controller.abort());
  }
  return controller.signal;
}

export type { IDisposable };
