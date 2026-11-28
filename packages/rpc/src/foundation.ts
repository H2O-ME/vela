/**
 * Layer 0：基础设施。
 *
 * 对齐 ZCode `packages/rpc/src/foundation.ts`：
 * IDisposable / DisposableStore / Event / Emitter / Relay / CancellationToken。
 *
 * Vela 的 Layer 1-2（序列化与传输）与 ZCode 不同——ZCode 用 VS Code 派生的
 * 二进制通道，Vela 用 JSON-RPC 2.0（见 `peer.ts`）。但 Layer 0 和 Layer 3+ 的事件
 * 语义可以原样复用，这样 `ProxyChannel` 的 `onXxx → listen` 映射才能成立。
 */

// ============================================================================
// Disposable
// ============================================================================

export interface IDisposable {
  dispose(): void;
}

export function toDisposable(fn: () => void): IDisposable {
  return { dispose: once(fn) };
}

function once(fn: () => void): () => void {
  let called = false;
  return () => {
    if (!called) {
      called = true;
      fn();
    }
  };
}

/**
 * DisposableStore 收集多个 IDisposable，统一释放。
 *
 * `add` 在已释放状态下会立即释放新项并告警——这防止"容器已经销毁后又挂上
 * 一个永不释放的监听器"这类隐蔽泄漏。
 */
export class DisposableStore implements IDisposable {
  private items = new Set<IDisposable>();
  private isDisposed = false;

  add<T extends IDisposable>(item: T): T {
    if (this.isDisposed) {
      console.warn("Adding to a disposed DisposableStore");
      item.dispose();
      return item;
    }
    this.items.add(item);
    return item;
  }

  dispose(): void {
    if (this.isDisposed) {
      return;
    }
    this.isDisposed = true;
    for (const item of this.items) {
      item.dispose();
    }
    this.items.clear();
  }
}

// ============================================================================
// Event / Emitter
// ============================================================================

/**
 * 事件订阅函数。
 *
 * 第二个参数 `onError` 是 Vela 对 ZCode `Event<T>` 的最小扩展：RPC 的
 * `rpc.listen` 失败时事件流里没有"错误帧"，调用方原本只能永远等 snapshot。
 * 这里把订阅期错误作为一次性通知交给消费方，**不混进正常事件流**——
 * 与 ZCode `ChannelClient` 在 EventError 时终止事件、而不是把错误当数据
 * 派发的语义一致。
 */
export type Event<T> = (
  listener: (e: T) => void,
  onError?: (error: unknown) => void,
) => IDisposable;

export namespace Event {
  export const None: Event<never> = () => ({ dispose() {} });

  export function toPromise<T>(event: Event<T>): Promise<T> {
    return new Promise<T>((resolve) => {
      const disposable = event((value) => {
        disposable.dispose();
        resolve(value);
      });
    });
  }

  export function map<I, O>(event: Event<I>, transform: (input: I) => O): Event<O> {
    return (listener) => event((value) => listener(transform(value)));
  }

  export function filter<T>(event: Event<T>, predicate: (value: T) => boolean): Event<T> {
    return (listener) => event((value) => {
      if (predicate(value)) listener(value);
    });
  }
}

interface EmitterOptions {
  onWillAddFirstListener?: () => void;
  onDidRemoveLastListener?: () => void;
}

/**
 * Emitter<T> 是事件的发射器。
 *
 * 关键设计（照 ZCode）：
 * - `onWillAddFirstListener`：第一个订阅者到来时触发（懒初始化资源）
 * - `onDidRemoveLastListener`：最后一个订阅者离开时触发（释放资源）
 *
 * 这个懒订阅机制是 ChannelClient 能"有人监听才发 listen 请求、无人监听就发
 * dispose 请求"的前提。少了它，任何一次属性访问都会在网络上留下一个永不回收的订阅。
 */
export class Emitter<T> implements IDisposable {
  private listeners = new Set<(e: T) => void>();
  private disposed = false;
  private readonly options?: EmitterOptions;

  constructor(options?: EmitterOptions) {
    this.options = options;
  }

  get event(): Event<T> {
    return (listener: (e: T) => void) => {
      if (this.disposed) {
        return { dispose() {} };
      }

      const isFirst = this.listeners.size === 0;
      this.listeners.add(listener);

      if (isFirst) {
        this.options?.onWillAddFirstListener?.();
      }

      return toDisposable(() => {
        this.listeners.delete(listener);
        if (this.listeners.size === 0) {
          this.options?.onDidRemoveLastListener?.();
        }
      });
    };
  }

  fire(value: T): void {
    if (this.disposed) {
      return;
    }
    // 复制一份再遍历：监听器在回调里取消订阅时不能影响本轮派发。
    for (const listener of [...this.listeners]) {
      listener(value);
    }
  }

  /** 当前监听器数量。`bufferEvent` 用它判断是否需要继续向源事件挂监听。 */
  listenerCount(): number {
    return this.listeners.size;
  }

  dispose(): void {
    this.disposed = true;
    this.listeners.clear();
  }
}

/** Relay：可动态切换输入源的事件中继器。 */
export class Relay<T> implements IDisposable {
  private readonly emitter = new Emitter<T>();
  private inputDisposable: IDisposable = { dispose() {} };

  readonly event = this.emitter.event;

  set input(event: Event<T>) {
    this.inputDisposable.dispose();
    this.inputDisposable = event((value) => this.emitter.fire(value));
  }

  dispose(): void {
    this.inputDisposable.dispose();
    this.emitter.dispose();
  }
}

/** EventMultiplexer：把多个事件源聚合成一个事件。 */
export class EventMultiplexer<T> implements IDisposable {
  private readonly emitter = new Emitter<T>();
  private readonly disposables: IDisposable[] = [];

  readonly event = this.emitter.event;

  add(event: Event<T>): IDisposable {
    const disposable = event((value) => this.emitter.fire(value));
    this.disposables.push(disposable);
    return disposable;
  }

  dispose(): void {
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    this.emitter.dispose();
  }
}

// ============================================================================
// CancellationToken
// ============================================================================

export interface CancellationToken {
  readonly isCancellationRequested: boolean;
  readonly onCancellationRequested: Event<void>;
}

export namespace CancellationToken {
  export const None: CancellationToken = {
    isCancellationRequested: false,
    onCancellationRequested: Event.None,
  };
}

export class CancellationTokenSource implements IDisposable {
  private _token?: CancellationToken;
  private readonly emitter = new Emitter<void>();
  private _isCancelled = false;

  get token(): CancellationToken {
    if (!this._token) {
      const self = this;
      this._token = {
        get isCancellationRequested() {
          return self._isCancelled;
        },
        onCancellationRequested: this.emitter.event,
      };
    }
    return this._token;
  }

  cancel(): void {
    if (!this._isCancelled) {
      this._isCancelled = true;
      this.emitter.fire();
    }
  }

  dispose(): void {
    this.emitter.dispose();
  }
}

/** 把 CancellationToken 转成 AbortSignal，供 JSON-RPC 的 call 使用。 */
export function toAbortSignal(token: CancellationToken): AbortSignal {
  const controller = new AbortController();
  if (token.isCancellationRequested) {
    controller.abort();
  } else {
    token.onCancellationRequested(() => controller.abort());
  }
  return controller.signal;
}
