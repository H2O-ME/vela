import assert from "node:assert/strict";
import test from "node:test";
import { createMessagePortTransport, type MessagePortLike } from "../src/transports.js";

/**
 * MessagePort 传输的两种运行时形状。
 *
 * 这组测试防的是两个已实际发生过的启动故障：
 * 1. Electron `MessagePortMain` 的 message 事件参数是 `{ data, ports }`，
 *    直接当原始消息交给 RpcPeer 会让所有请求被静默丢弃；
 * 2. `MessagePortMain` 必须显式 `start()` 才投递消息，只挂监听会永远收不到。
 */

class ElectronStylePort {
  started = false;
  readonly posted: unknown[] = [];
  private readonly messageListeners = new Set<(event: { data: unknown; ports: unknown[] }) => void>();
  private readonly closeListeners = new Set<() => void>();
  private readonly queued: unknown[] = [];

  // 刻意不实现 addEventListener：真实的 Electron MessagePortMain 没有它。

  on(type: string, listener: (...args: never[]) => void): void {
    if (type === "message") this.messageListeners.add(listener);
    if (type === "close") this.closeListeners.add(listener);
  }

  off(): void {
    // 测试结束时不需要清理：transport 的 dispose 不会影响断言。
  }

  postMessage(message: unknown): void {
    this.posted.push(message);
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    for (const message of this.queued.splice(0)) this.deliver(message);
  }

  /** 模拟 Host 收到一条消息：未 start 时排队，start 后一次投递。 */
  receive(message: unknown): void {
    if (this.started) this.deliver(message);
    else this.queued.push(message);
  }

  emitClose(): void {
    for (const listener of this.closeListeners) listener();
  }

  private deliver(message: unknown): void {
    for (const listener of this.messageListeners) {
      listener({ data: message, ports: [] });
    }
  }
}

class DomStylePort {
  readonly posted: unknown[] = [];
  started = false;
  private readonly listeners = new Set<(event: MessageEvent) => void>();

  addEventListener(type: string, listener: (event: MessageEvent) => void): void {
    if (type === "message") this.listeners.add(listener);
  }

  removeEventListener(): void {
    // 同上：测试不依赖清理行为。
  }

  start(): void {
    this.started = true;
  }

  postMessage(message: unknown): void {
    this.posted.push(message);
  }

  receive(message: unknown): void {
    for (const listener of this.listeners) {
      listener({ data: message } as MessageEvent);
    }
  }
}

test("Electron MessagePortMain：start() 后把 {data} 解包成原始消息", () => {
  const port = new ElectronStylePort();
  const received: unknown[] = [];
  const transport = createMessagePortTransport(port as unknown as MessagePortLike);

  assert.equal(port.started, true, "传输层必须调用 start()");

  transport.onMessage((message) => received.push(message));

  port.receive({ jsonrpc: "2.0", id: 1, method: "rpc.call" });

  assert.deepEqual(received, [{ jsonrpc: "2.0", id: 1, method: "rpc.call" }]);
});

test("DOM MessagePort：event.data 原样交付，send 走 postMessage", () => {
  const port = new DomStylePort();
  const received: unknown[] = [];
  const transport = createMessagePortTransport(port as unknown as MessagePortLike);
  transport.onMessage((message) => received.push(message));

  assert.equal(port.started, true);
  port.receive({ jsonrpc: "2.0", id: 2, result: null });
  transport.send({ jsonrpc: "2.0", id: 3, method: "rpc.call" });

  assert.deepEqual(received, [{ jsonrpc: "2.0", id: 2, result: null }]);
  assert.deepEqual(port.posted, [{ jsonrpc: "2.0", id: 3, method: "rpc.call" }]);
});

test("端口 close 走 onClose，而不是伪造一条消息", () => {
  const port = new ElectronStylePort();
  let closeReason: string | undefined;
  const received: unknown[] = [];

  const transport = createMessagePortTransport(port as unknown as MessagePortLike);
  transport.onMessage((message) => received.push(message));
  transport.onClose((reason) => {
    closeReason = reason;
  });

  port.emitClose();

  assert.equal(closeReason, "closed");
  assert.deepEqual(received, []);
});
