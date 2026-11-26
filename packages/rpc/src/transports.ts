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

  // 端口真实关闭必须走 onClose 回调，不能伪造一条消息塞进数据流：
  // 伪消息会被 peer 当成非法请求再回一条错误包，而挂起的调用永远不会被拒绝。
  const emitClose = (reason?: string): void => {
    for (const handler of [...closeHandlers]) handler(reason);
  };

  const cleanup = isDomMessagePort(port)
    ? installDomListeners(port, emit)
    : installNodeListeners(port, emit, emitClose);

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
  // messageerror 只说明这条消息反序列化失败；没有可用的请求 id，也就无法回错误。
  // 照 ZCode：直接丢弃，不往数据流里注入伪造帧。
  const onMessageError = (): void => undefined;

  port.addEventListener("message", onMessage);
  port.addEventListener("messageerror", onMessageError);
  // 部分实现不 start() 就不会投递消息；重复调用是无害的。
  port.start();

  return () => {
    port.removeEventListener("message", onMessage);
    port.removeEventListener("messageerror", onMessageError);
  };
}

function installNodeListeners(
  port: MessagePortLike,
  emit: (data: unknown) => void,
  emitClose: (reason?: string) => void,
): () => void {
  if (!port.on) return () => undefined;

  // Electron `MessagePortMain`（utilityProcess 侧）与 Node worker 的 MessagePort
  // 都用 EventEmitter 风格订阅，但载荷形状不同：
  // - Electron：message 事件参数是 `{ data, ports }`（MessageEvent 形状）；
  // - Node worker：直接传原始消息。
  // 对齐 ZCode `packages/desktop/src/host/electronPort.ts` 的适配语义，
  // 否则 RpcPeer 收到的是一层包装对象，所有请求都会被当作非法帧丢弃。
  const onMessage = (payload: unknown): void => {
    emit(isElectronMessageEvent(payload) ? payload.data : payload);
  };
  const onClose = (): void => emitClose("closed");

  port.on("message", onMessage);
  port.on("close", onClose);
  // Electron 的 MessagePortMain 必须显式 start() 才开始投递消息；
  // 只挂 `message` 监听不会自动启动（与 DOM MessagePort 的隐式 start 不同）。
  // 对齐 ZCode `host/electronPort.ts` 的 start() 适配。
  port.start?.();

  return () => {
    port.off?.("message", onMessage);
    port.off?.("close", onClose);
  };
}

/** Electron MessagePortMain 的 message 事件：`{ data, ports }`。 */
function isElectronMessageEvent(value: unknown): value is { data: unknown } {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  // RPC 帧本身是 JSON-RPC 对象（jsonrpc/method/id/params），不会同时带 data+ports。
  return "data" in record && "ports" in record;
}

export type { MessagePortLike };
