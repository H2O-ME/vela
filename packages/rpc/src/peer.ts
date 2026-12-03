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
import type { Event } from "./foundation.js";
import { Emitter } from "./foundation.js";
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
 * 入站请求 id 规范化。
 *
 * JSON-RPC 允许 string | number 作为 id，但 Vela 的两端都是本仓代码，客户端
 * 只发自增 number。只接受非负安全整数：字符串 id 会被原样写回传输层，等于
 * 把对端提供的任意标识当作响应路由键；Vela 没有任何需要字符串 id 的互操作方，
 * 因此不开放这条路径。无法安全回显的请求直接丢弃（JSON-RPC 规定对无法识别
 * 的 id 不应答），不执行 handler。
 */
function readRequestId(id: RequestId): number | null {
  if (typeof id !== "number" && typeof id !== "string") return null;
  // 显式十进制解析后再做规范化回比：只有"解析结果与原文完全一致"的
  // 非负安全整数才放行，字符串形式（"12"）也会被接受并转成数值。
  const parsed = Number.parseInt(String(id), 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || String(parsed) !== String(id)) return null;
  return parsed;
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
  /** 关闭通知：传输断开时让上层（ChannelServer）释放订阅，而不是等 Host.dispose。 */
  private readonly closeEmitter = new Emitter<void>();
  readonly onDidClose: Event<void> = (listener) => {
    if (!this.closed) return this.closeEmitter.event(listener);
    listener();
    return { dispose() {} };
  };
  private receivedReady = false;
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
    // A buffered port can deliver ready before the ChannelClient is attached.
    if (method === RpcVerbs.Ready && this.receivedReady) handler(undefined);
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

    try {
      try {
        this.transport.send({
          jsonrpc: "2.0",
          id,
          method,
          ...(params === undefined ? {} : { params }),
        } satisfies JsonRpcRequest);
      } catch (error) {
        const pending = this.pending.get(key);
        this.pending.delete(key);
        clearTimeout(pending?.timer);
        pending?.reject(error);
      }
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
    this.handleClose("RPC peer disposed");
    this.transport.close?.();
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
        pending.reject(rebuildRemoteError(message.error));
      } else {
        pending.resolve(message.result);
      }
      return;
    }

    if (isJsonRpcNotification(message)) {
      if (message.method === RpcVerbs.Ready) this.receivedReady = true;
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
    const id = readRequestId(request.id);
    // 无法安全回显的 id 不执行、不应答；否则后续 sendError 也只能拿它当路由键。
    if (id === null) return;

    const handler = this.handlers.get(request.method);
    if (!handler) {
      this.sendError(id, {
        code: RpcErrorCode.MethodNotFound,
        message: `Method not found: ${request.method}`,
      });
      return;
    }

    const abort = new AbortController();
    const key = String(id);
    this.activeRequests.set(key, abort);
    try {
      const result = await handler(request.params, abort.signal);
      if (this.closed) return;
      // result 为 undefined 时必须写成 null：JSON-RPC 2.0 要求响应必备 result 字段。
      this.transport.send({
        jsonrpc: "2.0",
        id,
        result: result === undefined ? null : result,
      });
    } catch (error) {
      this.onError?.(error, { method: request.method });
      this.sendError(id, toErrorObject(error));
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
    pending.reject(new RpcError(RpcErrorCode.RequestCancelled, "Cancelled"));
    try {
      this.notify(RpcVerbs.Cancel, { id });
    } catch (error) {
      this.onError?.(error, { method: RpcVerbs.Cancel });
    }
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
    for (const off of this.unsubscribers.splice(0)) off();
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(
        new RpcError(RpcErrorCode.InternalError, reason ?? "Transport closed"),
      );
      this.pending.delete(id);
    }
    this.abortActiveRequests();
    this.handlers.clear();
    this.notificationHandlers.clear();
    this.closeEmitter.fire();
    this.closeEmitter.dispose();
  }

  /** 连接/进程收尾：让所有在途 handler 看到取消，而不是悄悄泄漏。 */
  private abortActiveRequests(): void {
    for (const controller of this.activeRequests.values()) controller.abort();
    this.activeRequests.clear();
  }
}

/**
 * Error → JSON-RPC error object。
 *
 * `data` 的白名单照 ZCode `channelServer.ts` 的 `passthroughKeys`：
 * 机器可判的附加字段（`code` / `kind` / `status` / `retryAfterMs` / `taskId` /
 * `traceId` / `retryable` / `profileId` …）必须原样到达调用方。以前只保留
 * `{code,message}`，界面只能把一切错误当同一种"失败"展示，也没法按
 * `retryable` / `retryAfterMs` 决定重试。
 *
 * JSON-RPC 2.0 的外层 `code` 是协议错误码（数值），业务码放 `data.code`，
 * 两者不混用。
 */
const ERROR_PASSTHROUGH_KEYS = [
  "code",
  "kind",
  "status",
  "retryAfterMs",
  "data",
  "detail",
  "details",
  "taskId",
  "traceId",
  "retryable",
  "profileId",
] as const;

/**
 * 客户端侧错误重建（照 ZCode `channelClient.ts` 的 PromiseError 处理）：
 * - `data.name` / `data.stack` 还原为 Error 的 name 与 stack；
 * - passthrough 键**平铺**到 error 实例上（`error.retryable`、`error.retryAfterMs`
 *   可直接读），否则调用方必须知道字段埋在 `error.data` 里才能用。
 * data 原样保留，便于调试时看全量载荷。
 */
function rebuildRemoteError(error: JsonRpcErrorObject): RpcError {
  const data =
    typeof error.data === "object" && error.data !== null
      ? (error.data as Record<string, unknown>)
      : undefined;
  const rpcError = new RpcError(error.code, error.message, error.data);
  if (data === undefined) return rpcError;

  if (typeof data.name === "string" && data.name.length > 0) {
    (rpcError as unknown as { name: string }).name = data.name;
  }
  if (Array.isArray(data.stack)) {
    const stack = data.stack.filter((line): line is string => typeof line === "string");
    if (stack.length > 0) rpcError.stack = stack.join("\n");
  }
  for (const key of ERROR_PASSTHROUGH_KEYS) {
    const value = data[key];
    if (value !== undefined) {
      (rpcError as unknown as Record<string, unknown>)[key] = value;
    }
  }
  return rpcError;
}

export function toErrorObject(error: unknown): JsonRpcErrorObject {
  if (error instanceof RpcError) return error.toObject();
  if (error instanceof Error) {
    const payload: Record<string, unknown> = {
      name: error.name,
      ...(error.stack ? { stack: error.stack.split("\n") } : {}),
    };
    const record = error as Error & Record<string, unknown>;
    for (const key of ERROR_PASSTHROUGH_KEYS) {
      const value = record[key];
      if (value !== undefined) payload[key] = value;
    }
    return {
      code: RpcErrorCode.InternalError,
      message: error.message || error.name,
      data: payload,
    };
  }
  return { code: RpcErrorCode.InternalError, message: String(error) };
}
