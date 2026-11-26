import {
  RpcError,
  RpcErrorCode,
  isJsonRpcNotification,
  isJsonRpcRequest,
  isJsonRpcResponse,
  jsonRpcMessageSchema,
  type JsonRpcErrorObject,
  type JsonRpcRequest,
  type RequestId,
} from "@vela/shared/protocol";
import { RpcVerbs } from "./channels.shared.js";
import type { Transport } from "./transport.js";

export type MethodHandler = (params: unknown, signal: AbortSignal) => Promise<unknown> | unknown;

export type NotificationHandler = (params: unknown) => void;

export interface RpcServerOptions {
  /** 单次调用的超时；0 或负数表示不限时（长任务需要）。 */
  requestTimeoutMs?: number;
  onError?: (error: unknown, context: { method?: string }) => void;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  timer?: ReturnType<typeof setTimeout>;
}

/**
 * RPC 内核：同时具备 server 与 client 能力。
 *
 * 双向是刻意设计——Host 既要响应前端的调用，也要反向请求（例如工具执行中的
 * 交互式确认）。用一个类同时实现两侧，可以避免出现"只能单向"的中间层，
 * 也让 MessagePort 两端用完全相同的代码。
 */
export class RpcPeer {
  private readonly transport: Transport;
  private readonly handlers = new Map<string, MethodHandler>();
  private readonly notificationHandlers = new Map<string, NotificationHandler>();
  private readonly pending = new Map<string, PendingRequest>();
  /**
   * 服务端正在处理的请求 → 取消控制器。
   *
   * 对端发来 `rpc.cancel` 时中止对应控制器，handler 收到的 AbortSignal 因此
   * 变成"已取消"。这是 ZCode `ChannelServer.activeRequests` 的对应物。
   */
  private readonly activeRequests = new Map<string, AbortController>();
  private readonly unsubscribers: Array<() => void> = [];
  private nextId = 1;
  private closed = false;
  private readonly requestTimeoutMs: number;
  private readonly onError?: RpcServerOptions["onError"];

  constructor(transport: Transport, options: RpcServerOptions = {}) {
    this.transport = transport;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 0;
    this.onError = options.onError;

    // `rpc.cancel` 是协议内建通知（ZCode 的 RequestType.PromiseCancel），
    // 由内核处理，业务层不应注册同名方法。
    this.notificationHandlers.set(RpcVerbs.Cancel, (params) => this.handleCancel(params));

    this.unsubscribers.push(transport.onMessage((msg) => this.handleMessage(msg)));
    if (transport.onClose) {
      this.unsubscribers.push(transport.onClose((reason) => this.handleClose(reason)));
    }
  }

  /** 注册一个方法处理器；重复注册同一方法视为配置错误，直接抛错而非静默覆盖。 */
  register(method: string, handler: MethodHandler): void {
    if (this.handlers.has(method)) {
      throw new Error(`RPC method already registered: ${method}`);
    }
    this.handlers.set(method, handler);
  }

  registerAll(entries: Record<string, MethodHandler>): void {
    for (const [name, handler] of Object.entries(entries)) this.register(name, handler);
  }

  /**
   * 注册一个**单向通知**处理器（客户端 → 服务端方向的 `notify`）。
   *
   * 与 `register` 的区别：通知不需要返回值，也不会产生响应包。
   * 事件推送（`rpc.event`）走这里——把它注册成普通 method 会让每条推送
   * 都回一个空响应，在流式高频场景下纯属浪费带宽。
   */
  onNotification(method: string, handler: NotificationHandler): () => void {
    if (this.notificationHandlers.has(method)) {
      throw new Error(`RPC notification already registered: ${method}`);
    }
    this.notificationHandlers.set(method, handler);
    return () => {
      this.notificationHandlers.delete(method);
    };
  }

  /** 发起调用。失败一律以 RpcError 拒绝，调用方无需分辨底层错误形状。 */
  async call(method: string, params?: unknown, signal?: AbortSignal): Promise<unknown> {
    if (this.closed) {
      throw new RpcError(RpcErrorCode.InternalError, "RPC peer is closed");
    }
    // 已经取消的调用连请求都不发（ZCode 在 ChannelClient 里做同样判断）。
    if (signal?.aborted) {
      throw new RpcError(RpcErrorCode.RequestCancelled, "Cancelled");
    }

    const id = this.nextId++;
    const key = String(id);

    const promise = new Promise<unknown>((resolve, reject) => {
      const pending: PendingRequest = { resolve, reject };
      if (this.requestTimeoutMs > 0) {
        pending.timer = setTimeout(() => {
          this.pending.delete(key);
          reject(
            new RpcError(RpcErrorCode.InternalError, `RPC call timed out: ${method}`),
          );
        }, this.requestTimeoutMs);
      }
      this.pending.set(key, pending);
    });

    // 取消必须**通知对端**，而不只是本地拒掉 Promise：
    // 否则服务端会继续跑一段没人要的长任务（ZCode 的 PromiseCancel 语义）。
    const onOuterAbort = (): void => this.cancelCall(key, id);
    signal?.addEventListener("abort", onOuterAbort, { once: true });

    this.transport.send({
      jsonrpc: "2.0",
      id,
      method,
      ...(params === undefined ? {} : { params }),
    } satisfies JsonRpcRequest);

    try {
      return await promise;
    } finally {
      signal?.removeEventListener("abort", onOuterAbort);
    }
  }

  /** 发送单向通知，不等待响应。 */
  notify(method: string, params?: unknown): void {
    if (this.closed) return;
    this.transport.send({
      jsonrpc: "2.0",
      method,
      ...(params === undefined ? {} : { params }),
    });
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    for (const off of this.unsubscribers) off();
    this.unsubscribers.length = 0;
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(new RpcError(RpcErrorCode.InternalError, "RPC peer disposed"));
      this.pending.delete(id);
    }
    this.abortActiveRequests();
    this.handlers.clear();
    this.notificationHandlers.clear();
  }

  private async handleMessage(raw: unknown): Promise<void> {
    // 解析失败必须给出 -32700，而不是静默丢弃：静默会让对端一直等到超时。
    if (typeof raw === "string") {
      try {
        raw = JSON.parse(raw);
      } catch {
        this.sendError(null, {
          code: RpcErrorCode.ParseError,
          message: "Invalid JSON payload",
        });
        return;
      }
    }

    const parsed = jsonRpcMessageSchema.safeParse(raw);
    if (!parsed.success) {
      this.sendError(null, {
        code: RpcErrorCode.InvalidRequest,
        message: "Invalid JSON-RPC message",
        data: parsed.error.issues,
      });
      return;
    }

    const message = parsed.data;

    if (isJsonRpcResponse(message)) {
      const key = String(message.id);
      const pending = this.pending.get(key);
      if (!pending) return; // 迟到的响应（可能已超时），静默忽略
      this.pending.delete(key);
      clearTimeout(pending.timer);
      if ("error" in message) {
        pending.reject(new RpcError(message.error.code, message.error.message, message.error.data));
      } else {
        pending.resolve(message.result);
      }
      return;
    }

    if (isJsonRpcNotification(message)) {
      // 通知不返回任何内容；处理器异常只上报，不产生响应。
      // 先查通知专用表，再退回到普通方法表——这样服务端也能用 notify 触发
      // 一个"只读副作用"的方法（例如日志落盘），而不必再造一套动词。
      const notificationHandler = this.notificationHandlers.get(message.method);
      if (notificationHandler) {
        try {
          notificationHandler(message.params);
        } catch (error) {
          this.onError?.(error, { method: message.method });
        }
        return;
      }

      try {
        await this.handlers.get(message.method)?.(message.params, new AbortController().signal);
      } catch (error) {
        this.onError?.(error, { method: message.method });
      }
      return;
    }

    if (isJsonRpcRequest(message)) {
      await this.handleRequest(message);
    }
  }

  private async handleRequest(request: JsonRpcRequest): Promise<void> {
    const handler = this.handlers.get(request.method);
    if (!handler) {
      this.sendError(request.id, {
        code: RpcErrorCode.MethodNotFound,
        message: `Method not found: ${request.method}`,
      });
      return;
    }

    const abort = new AbortController();
    const key = String(request.id);
    this.activeRequests.set(key, abort);
    try {
      const result = await handler(request.params, abort.signal);
      // result 为 undefined 时必须写成 null：JSON-RPC 2.0 要求响应必备 result 字段。
      this.transport.send({
        jsonrpc: "2.0",
        id: request.id,
        result: result === undefined ? null : result,
      });
    } catch (error) {
      this.onError?.(error, { method: request.method });
      this.sendError(request.id, toErrorObject(error));
    } finally {
      this.activeRequests.delete(key);
    }
  }

  private sendError(id: RequestId | null, error: JsonRpcErrorObject): void {
    if (this.closed) return;
    this.transport.send({ jsonrpc: "2.0", id, error });
  }

  /**
   * 本地拒绝 + 通知对端停止。
   *
   * 顺序有意为之：先从 pending 摘除（迟到的响应会被静默忽略），再发通知，
   * 最后 reject。这样即使 notify 抛错（传输已关闭），调用方也能收到取消结果。
   */
  private cancelCall(key: string, id: number): void {
    const pending = this.pending.get(key);
    if (!pending) return;
    this.pending.delete(key);
    clearTimeout(pending.timer);
    this.notify(RpcVerbs.Cancel, { id });
    pending.reject(new RpcError(RpcErrorCode.RequestCancelled, "Cancelled"));
  }

  /** 对端取消：中止对应请求的 AbortSignal（ZCode 的 `cts.cancel()`）。 */
  private handleCancel(params: unknown): void {
    const id = (params as { id?: RequestId } | undefined)?.id;
    if (id === undefined || id === null) return;
    this.activeRequests.get(String(id))?.abort();
  }

  private handleClose(reason?: string): void {
    if (this.closed) return;
    this.closed = true;
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(
        new RpcError(RpcErrorCode.InternalError, reason ?? "Transport closed"),
      );
      this.pending.delete(id);
    }
    this.abortActiveRequests();
  }

  /** 连接/进程收尾：让所有在途 handler 看到取消，而不是悄悄泄漏。 */
  private abortActiveRequests(): void {
    for (const controller of this.activeRequests.values()) controller.abort();
    this.activeRequests.clear();
  }
}

export function toErrorObject(error: unknown): JsonRpcErrorObject {
  if (error instanceof RpcError) return error.toObject();
  if (error instanceof Error) {
    return { code: RpcErrorCode.InternalError, message: error.message || error.name };
  }
  return { code: RpcErrorCode.InternalError, message: String(error) };
}
