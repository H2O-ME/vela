import type { Transport } from "./transport.js";

/**
 * 进程内直连传输：零序列化开销，用于测试与同进程装配。
 *
 * 未监听时**缓存消息**而不是丢弃：这与真实 MessagePort 的语义一致——
 * Host 在 renderer 挂上 onMessage 之前就发出的 `rpc.ready` 会被端口缓存，
 * renderer 一监听就能收到。若 loopback 直接丢弃，Host 侧 ready 先于客户端
 * 构造的装配顺序会让 ChannelClient 永远等不到 Initialize。
 */
export function createLoopbackPair(): [Transport, Transport] {
  return createBufferedTransportPair();
}

interface BufferedEndpoint {
  handlers: Set<(m: unknown) => void>;
  pending: unknown[];
  closeHandlers: Set<() => void>;
}

function createBufferedTransportPair(): [Transport, Transport] {
  const a: BufferedEndpoint = { handlers: new Set(), pending: [], closeHandlers: new Set() };
  const b: BufferedEndpoint = { handlers: new Set(), pending: [], closeHandlers: new Set() };
  let closed = false;

  const deliver = (to: BufferedEndpoint, message: unknown): void => {
    if (closed) return;
    if (to.handlers.size === 0) {
      to.pending.push(message);
      return;
    }
    for (const handler of [...to.handlers]) handler(structuredClone(message));
  };

  const flush = (endpoint: BufferedEndpoint): void => {
    const queued = endpoint.pending;
    endpoint.pending = [];
    for (const message of queued) {
      for (const handler of [...endpoint.handlers]) handler(structuredClone(message));
    }
  };

  const makeTransport = (self: BufferedEndpoint, peer: BufferedEndpoint): Transport => ({
    send: (message) => {
      if (closed) throw new Error("Transport closed");
      // 异步投递，模拟真实信道的"不同步"特性，避免测试掩盖时序 bug。
      queueMicrotask(() => deliver(peer, message));
    },
    onMessage: (handler) => {
      self.handlers.add(handler);
      // 先挂 handler 再 flush：保证缓存的 Initialize 不会在监听之前被消费。
      queueMicrotask(() => flush(self));
      return () => self.handlers.delete(handler);
    },
    onClose: (handler) => {
      if (closed) handler("closed");
      else self.closeHandlers.add(handler);
      return () => self.closeHandlers.delete(handler);
    },
    close: () => {
      if (closed) return;
      closed = true;
      for (const endpoint of [self, peer]) {
        for (const handler of [...endpoint.closeHandlers]) handler();
        endpoint.closeHandlers.clear();
        endpoint.handlers.clear();
        endpoint.pending.length = 0;
      }
    },
  });

  return [makeTransport(a, b), makeTransport(b, a)];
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
  let initialMessages: unknown[] | null = [];
  let closed = false;
  let detachPortListeners = (): void => {};

  const emit = (data: unknown): void => {
    if (initialMessages) { initialMessages.push(data); return; }
    for (const handler of [...handlers]) handler(data);
  };

  // 端口真实关闭必须走 onClose 回调，不能伪造一条消息塞进数据流：
  // 伪消息会被 peer 当成非法请求再回一条错误包，而挂起的调用永远不会被拒绝。
  const emitClose = (reason?: string): void => {
    if (closed) return;
    closed = true;
    detachPortListeners();
    initialMessages = null;
    handlers.clear();
    for (const handler of [...closeHandlers]) handler(reason);
    closeHandlers.clear();
  };

  detachPortListeners = isDomMessagePort(port)
    ? installDomListeners(port, emit, emitClose)
    : installNodeListeners(port, emit, emitClose);
  if (closed) detachPortListeners();

  return {
    send: (message) => {
      if (closed) throw new Error("Transport closed");
      port.postMessage(message);
    },
    onMessage: (handler) => {
      handlers.add(handler);
      const queued = initialMessages;
      initialMessages = null;
      if (queued) for (const message of queued) handler(message);
      return () => handlers.delete(handler);
    },
    onClose: (handler) => {
      if (closed) handler("closed");
      else closeHandlers.add(handler);
      return () => closeHandlers.delete(handler);
    },
    close: () => {
      emitClose("closed");
      port.close?.();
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

function installDomListeners(port: DomMessagePort, emit: (data: unknown) => void, emitClose: (reason: string) => void): () => void {
  const onMessage = (event: MessageEvent): void => emit(event.data);
  const onClose = (): void => emitClose("closed");
  // messageerror 只说明这条消息反序列化失败；没有可用的请求 id，也就无法回错误。
  // 照 ZCode：直接丢弃，不往数据流里注入伪造帧。
  const onMessageError = (): void => undefined;

  port.addEventListener("message", onMessage);
  port.addEventListener("messageerror", onMessageError);
  port.addEventListener("close", onClose);
  // 部分实现不 start() 就不会投递消息；重复调用是无害的。
  port.start();

  return () => {
    port.removeEventListener("message", onMessage);
    port.removeEventListener("messageerror", onMessageError);
    port.removeEventListener("close", onClose);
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
