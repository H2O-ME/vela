import type { Transport } from "./transport.js";

/** 进程内直连传输：零序列化开销，用于测试与同进程装配。 */
export function createLoopbackPair(): [Transport, Transport] {
  const handlersA = new Set<(m: unknown) => void>();
  const handlersB = new Set<(m: unknown) => void>();

  const a: Transport = {
    send: (message) => {
      // 异步投递，模拟真实信道的"不同步"特性，避免测试掩盖时序 bug。
      queueMicrotask(() => {
        for (const handler of [...handlersB]) handler(structuredClone(message));
      });
    },
    onMessage: (handler) => {
      handlersA.add(handler);
      return () => handlersA.delete(handler);
    },
  };

  const b: Transport = {
    send: (message) => {
      queueMicrotask(() => {
        for (const handler of [...handlersA]) handler(structuredClone(message));
      });
    },
    onMessage: (handler) => {
      handlersB.add(handler);
      return () => handlersB.delete(handler);
    },
  };

  return [a, b];
}

/**
 * MessagePort 传输。
 *
 * 必须同时支持两种 MessagePort 实现，这不是防御性编程而是实际需要：
 * - 浏览器 / renderer：DOM 风格，`addEventListener("message")`、`start()`，
 *   消息在 `event.data` 里。
 * - Node（Electron utilityProcess 内的 MessagePort）：EventEmitter 风格，
 *   `on("message")`，消息是回调的第一个参数。
 *
 * 之所以不统一成一种：两种实现都由各自的运行时铸造，无法替换；
 * 而共用同一个 transport 能让 RPC 内核完全不感知自己跑在哪一侧。
 */
export function createMessagePortTransport(port: MessagePortLike): Transport {
  const handlers = new Set<(m: unknown) => void>();
  const closeHandlers = new Set<(reason?: string) => void>();

  const emit = (data: unknown): void => {
    for (const handler of [...handlers]) handler(data);
  };

  const cleanup =
    isDomMessagePort(port)
      ? installDomListeners(port, emit)
      : installNodeListeners(port, emit);

  return {
    send: (message) => {
      if (isDomMessagePort(port)) port.postMessage(message);
      else port.postMessage(message);
    },
    onMessage: (handler) => {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    onClose: (handler) => {
      closeHandlers.add(handler);
      return () => closeHandlers.delete(handler);
    },
    close: () => {
      cleanup();
      handlers.clear();
      for (const handler of [...closeHandlers]) handler("closed");
      closeHandlers.clear();
      if (isDomMessagePort(port)) port.close();
      else port.close?.();
    },
  };
}

/** 两种实现的公共能力子集。 */
interface MessagePortLike {
  postMessage(message: unknown, transfer?: unknown[]): void;
  close?(): void;
  start?(): void;
  addEventListener?(type: string, listener: (event: MessageEvent) => void): void;
  removeEventListener?(type: string, listener: (event: MessageEvent) => void): void;
  on?(type: string, listener: (data: unknown) => void): void;
  off?(type: string, listener: (data: unknown) => void): void;
}

interface DomMessagePort extends MessagePortLike {
  addEventListener(type: string, listener: (event: MessageEvent) => void): void;
  removeEventListener(type: string, listener: (event: MessageEvent) => void): void;
  close(): void;
  start(): void;
}

function isDomMessagePort(port: MessagePortLike): port is DomMessagePort {
  return typeof port.addEventListener === "function" && typeof port.start === "function";
}

function installDomListeners(port: DomMessagePort, emit: (data: unknown) => void): () => void {
  const onMessage = (event: MessageEvent): void => emit(event.data);
  const onMessageError = (): void => {
    emit({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "Message deserialization failed" },
    });
  };

  port.addEventListener("message", onMessage);
  port.addEventListener("messageerror", onMessageError);
  // 部分实现不 start() 就不会投递消息；重复调用是无害的。
  port.start();

  return () => {
    port.removeEventListener("message", onMessage);
    port.removeEventListener("messageerror", onMessageError);
  };
}

function installNodeListeners(port: MessagePortLike, emit: (data: unknown) => void): () => void {
  if (!port.on) return () => undefined;

  // Node 的 MessagePort 会把消息作为回调的第一个参数传入。
  const onMessage = (data: unknown): void => emit(data);
  const onClose = (): void => emit({ __closed: true });

  port.on("message", onMessage);
  port.on("close", onClose);

  return () => {
    port.off?.("message", onMessage);
    port.off?.("close", onClose);
  };
}

export type { MessagePortLike };
