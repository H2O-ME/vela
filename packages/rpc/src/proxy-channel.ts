import { DisposableStore, Emitter, type Event, type IDisposable } from "./foundation.js";
import type { IChannel, IServerChannel } from "./channels.shared.js";

/**
 * ProxyChannel —— 服务自动代理。
 *
 * 直接对齐 ZCode `packages/rpc/src/proxy-channel.ts`。
 *
 * 没有它时，每个服务都要手写一个 `IServerChannel`，用 switch 把 command 映射到方法：
 *
 *   class FileServiceChannel implements IServerChannel {
 *     call(ctx, command, arg) {
 *       switch (command) {
 *         case "readFile": return this.service.readFile(arg);
 *         ...
 *       }
 *     }
 *   }
 *
 * 有了它，一行搞定：
 *
 *   server.registerChannel(name, ProxyChannel.fromService(service));
 *   const service = ProxyChannel.toService<IFileService>(channelClient.getChannel(name));
 *
 * 约定（照 ZCode）：
 * - `onXxx` 属性 → 事件，映射到 `listen`
 * - `onDynamicXxx(params)` → 动态事件，调用后返回 `Event`
 * - 其他函数 → RPC 方法，映射到 `call`
 */
export namespace ProxyChannel {
  /**
   * 服务端：把一个 service 对象自动包装为 `IServerChannel`。
   *
   * 事件会被 buffer：即使订阅者来得比第一次事件晚，也不会丢。
   * 这对"Host 早已推送 status、UI 挂载时才订阅"这类时序是必需的。
   */
  export function fromService<TContext = string>(
    service: object,
    disposables?: DisposableStore,
  ): IServerChannel<TContext> {
    const handler = service as Record<string, unknown>;
    const eventMap = new Map<string, Event<unknown>>();

    for (const key of Object.keys(handler)) {
      if (isEvent(key) && !isDynamicEvent(key) && typeof handler[key] === "function") {
        const buffered = bufferEvent(handler[key] as Event<unknown>);
        eventMap.set(key, buffered);
        disposables?.add({ dispose: () => buffered(() => undefined).dispose() });
      }
    }

    return {
      listen<T>(_ctx: TContext, event: string, arg?: unknown): Event<T> {
        const cached = eventMap.get(event);
        if (cached) {
          return cached as Event<T>;
        }

        const target = handler[event];
        if (typeof target === "function") {
          if (isDynamicEvent(event)) {
            return (target as (arg?: unknown) => Event<T>).call(handler, arg);
          }
          if (isEvent(event)) {
            // 懒发现：Proxy 服务（或 class 原型上的 getter）可能不在 Object.keys 里。
            const buffered = bufferEvent(target as Event<unknown>);
            eventMap.set(event, buffered);
            return buffered as Event<T>;
          }
        }

        throw new Error("Event not found: " + event);
      },

      async call<T>(_ctx: TContext, command: string, arg?: unknown): Promise<T> {
        const target = handler[command];
        if (typeof target !== "function") {
          throw new Error("Method not found: " + command);
        }
        // ZCode 的 call 收 args 数组（二进制通道一次传多参）；
        // Vela 的 JSON-RPC 只有一个 params，服务方法一律单参数对象，因此直接透传。
        return (target as (arg?: unknown) => T | Promise<T>).call(handler, arg) as Promise<T>;
      },
    };
  }

  /**
   * 客户端：把 `IChannel` 包装成类型安全的 service 对象。
   *
   * 用 ES6 Proxy 拦截属性访问：
   * - `onXxx` → `channel.listen(propKey)`
   * - 其他 → 返回一个函数，调用时变成 `channel.call(propKey, arg)`
   */
  export function toService<T extends object>(
    channel: IChannel,
    options?: { context?: unknown },
  ): T {
    return new Proxy({} as T, {
      get(target, propKey, receiver) {
        // React 开发态、日志工具与浏览器运行时会探测 Symbol / then 等内置属性。
        // ZCode 曾因把所有未知属性都当 RPC 成员处理，导致读取 `Symbol.toStringTag`
        // 直接抛错、读取 `then` 把普通 service 误判成 thenable，进而在重渲染时炸掉。
        // 这类运行时探测属性必须回退到普通对象语义。
        if (typeof propKey === "symbol") {
          return Reflect.get(target as object, propKey, receiver);
        }

        if (typeof propKey === "string") {
          if (propKey === "then") {
            return undefined;
          }

          if (isDynamicEvent(propKey)) {
            return (arg: unknown) => channel.listen(propKey, arg);
          }

          if (isEvent(propKey)) {
            return channel.listen(propKey);
          }

          return async (...args: unknown[]) => {
            // Vela 服务方法一律单对象参数；多实参是调用方的签名漂移，
            // 打包成数组会让服务端收到形状不对的 params，不如原样透出让 schema 校验失败。
            const arg = args.length > 1 ? args : args[0];
            return channel.call(propKey, arg);
          };
        }

        return Reflect.get(target as object, propKey, receiver);
      },
    });
  }
}

/** 匹配 `onXxx` 事件命名约定。 */
function isEvent(name: string): boolean {
  return (
    name.length >= 3 &&
    name[0] === "o" &&
    name[1] === "n" &&
    name.charCodeAt(2) >= 65 &&
    name.charCodeAt(2) <= 90
  );
}

/** 匹配 `onDynamicXxx` 动态事件命名约定。 */
function isDynamicEvent(name: string): boolean {
  return (
    name.length >= 10 &&
    name.startsWith("onDynamic") &&
    name.charCodeAt(9) >= 65 &&
    name.charCodeAt(9) <= 90
  );
}

/**
 * 缓冲事件：无人订阅时把事件存起来，一有订阅者就 flush。
 *
 * 照 ZCode 的 `bufferEvent`：只有在**有监听器**期间才向源事件挂监听，
 * 最后一个监听器离开时释放上游并清空 buffer——避免服务端空转与 buffer 无限增长。
 */
function bufferEvent<T>(event: Event<T>): Event<T> {
  const emitter = new Emitter<T>();
  let upstream: IDisposable | null = null;
  let buffer: T[] = [];

  return (listener) => {
    if (!upstream) {
      upstream = event((value) => {
        if (emitter.listenerCount() > 0) {
          emitter.fire(value);
        } else {
          buffer.push(value);
        }
      });
    }

    const disposable = emitter.event(listener);

    // 新订阅者先收到积压事件，再接收后续推送。
    if (buffer.length > 0) {
      const pending = buffer;
      buffer = [];
      for (const value of pending) listener(value);
    }

    return {
      dispose: () => {
        disposable.dispose();
        if (emitter.listenerCount() === 0 && upstream) {
          upstream.dispose();
          upstream = null;
          buffer = [];
        }
      },
    };
  };
}
