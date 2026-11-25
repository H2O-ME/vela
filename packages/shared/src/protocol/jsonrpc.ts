import { z } from "zod";

/**
 * JSON-RPC 2.0 信封。
 *
 * Vela 在整条链路上统一使用 JSON-RPC 2.0：
 *   Renderer --MessagePort--> Host(utilityProcess) --MessagePort--> Agent runtime
 * 好处是任何一跳都可以被日志、录制、重放，且不需要为每层设计不同的信封格式。
 *
 * 说明：这里保留显式 `jsonrpc: "2.0"` 判别字段（ZCode 的做法是省掉它靠结构判别），
 * 因为我们的传输可能承载来自不同版本的客户端，显式判别能让版本错配直接报 -32600，
 * 而不是被误解析成某种业务消息。
 */
export const JSON_RPC_VERSION = "2.0" as const;

export const requestIdSchema = z.union([z.string().min(1), z.number().int()]);

export type RequestId = z.infer<typeof requestIdSchema>;

export const jsonRpcRequestSchema = z
  .object({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: requestIdSchema,
    method: z.string().min(1),
    params: z.unknown().optional(),
  })
  .strict();

export type JsonRpcRequest = z.infer<typeof jsonRpcRequestSchema>;

export const jsonRpcNotificationSchema = z
  .object({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    method: z.string().min(1),
    params: z.unknown().optional(),
  })
  .strict();

export type JsonRpcNotification = z.infer<typeof jsonRpcNotificationSchema>;

export const jsonRpcErrorObjectSchema = z
  .object({
    code: z.number().int(),
    message: z.string().min(1),
    data: z.unknown().optional(),
  })
  .strict();

export type JsonRpcErrorObject = z.infer<typeof jsonRpcErrorObjectSchema>;

export const jsonRpcSuccessResponseSchema = z
  .object({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: requestIdSchema,
    result: z.unknown(),
  })
  .strict();

export const jsonRpcErrorResponseSchema = z
  .object({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: requestIdSchema.nullable(),
    error: jsonRpcErrorObjectSchema,
  })
  .strict();

export const jsonRpcResponseSchema = z.union([
  jsonRpcSuccessResponseSchema,
  jsonRpcErrorResponseSchema,
]);

export type JsonRpcResponse = z.infer<typeof jsonRpcResponseSchema>;

export const jsonRpcMessageSchema = z.union([
  jsonRpcRequestSchema,
  jsonRpcNotificationSchema,
  jsonRpcResponseSchema,
]);

export type JsonRpcMessage = z.infer<typeof jsonRpcMessageSchema>;

/** 标准错误码 + Vela 扩展码。扩展码保持在 -32000..-32099 规范保留区间内。 */
export const RpcErrorCode = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  InternalError: -32603,
  /** 请求被取消（AbortSignal 触发）。 */
  RequestCancelled: -32800,
  /** 会话不存在或已关闭。 */
  SessionUnavailable: -32004,
  /** 权限被拒绝。 */
  PermissionDenied: -32005,
  /** Agent 运行时尚未就绪。 */
  RuntimeNotReady: -32006,
} as const;

export type RpcErrorCodeValue = (typeof RpcErrorCode)[keyof typeof RpcErrorCode];

export class RpcError extends Error {
  readonly code: number;
  readonly data: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "RpcError";
    this.code = code;
    this.data = data;
  }

  toObject(): JsonRpcErrorObject {
    return this.data === undefined
      ? { code: this.code, message: this.message }
      : { code: this.code, message: this.message, data: this.data };
  }
}

export function isJsonRpcRequest(msg: JsonRpcMessage): msg is JsonRpcRequest {
  return "id" in msg && "method" in msg;
}

export function isJsonRpcNotification(msg: JsonRpcMessage): msg is JsonRpcNotification {
  return !("id" in msg) && "method" in msg;
}

export function isJsonRpcResponse(msg: JsonRpcMessage): msg is JsonRpcResponse {
  return "id" in msg && !("method" in msg);
}
