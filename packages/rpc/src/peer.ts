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
  abort: AbortController;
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
  private readonly unsubscribers: Array<() => void> = [];
  private nextId = 1;
  private closed = false;
  private readonly requestTimeoutMs: number;
  private readonly onError?: RpcServerOptions["onError"];

  constructor(transport: Transport, options: RpcServerOptions = {}) {
    this.transport = transport;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 0;
    this.onError = options.onError;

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
    const id = this.nextId++;
    const abort = new AbortController();
    const onOuterAbort = () => abort.abort();
    signal?.addEventListener("abort", onOuterAbort, { once: true });

    const promise = new Promise<unknown>((resolve, reject) => {
      const pending: PendingRequest = { resolve, reject, abort };
      if (this.requestTimeoutMs > 0) {
        pending.timer = setTimeout(() => {
          this.pending.delete(String(id));
          reject(
            new RpcError(RpcErrorCode.InternalError, `RPC call timed out: ${method}`),
          );
        }, this.requestTimeoutMs);
      }
      this.pending.set(String(id), pending);
    });

    if (abort.signal.aborted) {
      this.settleReject(String(id), new RpcError(RpcErrorCode.RequestCancelled, "Cancelled"));
      throw new RpcError(RpcErrorCode.RequestCancelled, "Cancelled");
    }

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
    }
  }

  private sendError(id: RequestId | null, error: JsonRpcErrorObject): void {
    if (this.closed) return;
    this.transport.send({ jsonrpc: "2.0", id, error });
  }

  private settleReject(key: string, error: unknown): void {
    const pending = this.pending.get(key);
    if (!pending) return;
    this.pending.delete(key);
    clearTimeout(pending.timer);
    pending.reject(error);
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
  }
}

export function toErrorObject(error: unknown): JsonRpcErrorObject {
  if (error instanceof RpcError) return error.toObject();
  if (error instanceof Error) {
    return { code: RpcErrorCode.InternalError, message: error.message || error.name };
  }
  return { code: RpcErrorCode.InternalError, message: String(error) };
}
