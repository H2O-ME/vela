import { APICallError, RetryError } from "ai";

/**
 * 模型请求失败分类与重试预算（对齐 ZCode `adapters/src/model` 的
 * `retry-policy.ts` / `runner-retry.ts` / `failure-classifier.ts` /
 * `failure-inspection.ts`）。
 *
 * 分层照 ZCode：AI SDK 内部重试关闭（maxRetries: 0），重试决策由本层统一做 ——
 * SDK 的重试拿不到 Retry-After、也区分不了"值得重试的瞬态失败"与
 * "内容过滤这类确定性失败"。分类结果同时是 UI 错误信息的来源：
 * `SessionErrorInfo` 的 code / retryable 从这里经 runtime 透传。
 *
 * ZCode 还有 ProviderBusinessError 深挖、准入冷却、off-peak 排队、
 * 账号 token 刷新等分支；Vela 没有对应基础设施，不移植（见 AGENTS.md 第 10 条）。
 */

export const ModelErrorCode = {
  ModelRequestFailed: "model_request_failed",
  ModelRequestCancelled: "model_request_cancelled",
  ModelRequestTimeout: "model_request_timeout",
  ModelRateLimited: "model_rate_limited",
  ModelContextExceeded: "model_context_exceeded",
  ProviderNotConfigured: "provider_not_configured",
  ModelNotFound: "model_not_found",
  InvalidModelRequest: "invalid_model_request",
  InvalidModelResponse: "invalid_model_response",
} as const;

export type ModelErrorCode =
  (typeof ModelErrorCode)[keyof typeof ModelErrorCode];

export const ModelRetryReason = {
  RateLimited: "rate_limited",
  ProviderOverloaded: "provider_overloaded",
  ServerError: "server_error",
  NetworkError: "network_error",
  Timeout: "timeout",
  StreamIdleTimeout: "stream_idle_timeout",
  AuthRefresh: "auth_refresh",
} as const;

export type ModelRetryReason =
  (typeof ModelRetryReason)[keyof typeof ModelRetryReason];

export const ModelFailureReason = {
  ...ModelRetryReason,
  AuthFailed: "auth_failed",
  Cancelled: "cancelled",
  ContextExceeded: "context_exceeded",
  InvalidRequest: "invalid_request",
  ProviderNotConfigured: "provider_not_configured",
  ProxyError: "proxy_error",
  TlsError: "tls_error",
  Unknown: "unknown",
} as const;

export type ModelFailureReason =
  (typeof ModelFailureReason)[keyof typeof ModelFailureReason];

export interface ClassifiedModelFailure {
  code: ModelErrorCode;
  message: string;
  reason: ModelFailureReason;
  retryReason: ModelRetryReason;
  retryable: boolean;
  retryAfterMs?: number;
  statusCode?: number;
}

export function isRetryableFailure(failure: ClassifiedModelFailure): boolean {
  return failure.retryable && failure.reason !== ModelFailureReason.Cancelled;
}

// ---------------------------------------------------------------------------
// 重试预算（ZCode retry-policy.ts：档位、退避曲线与抖动）
// ---------------------------------------------------------------------------

export interface ModelRetryOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  backoffFactor?: number;
  maxDelayMs?: number;
  jitter?: boolean;
}

export type ResolvedRetryOptions = Required<ModelRetryOptions>;

const DEFAULT_MAX_RETRIES = 10;
const DEFAULT_RETRY_BASE_DELAY_MS = 2_000;
const DEFAULT_RETRY_BACKOFF_FACTOR = 2;
const DEFAULT_RETRY_MAX_DELAY_MS = 60_000;

const ENV_MODEL_RETRY_MAX_RETRIES = "VELA_MODEL_RETRY_MAX_RETRIES";
const ENV_MODEL_RETRY_BASE_DELAY_MS = "VELA_MODEL_RETRY_BASE_DELAY_MS";
const ENV_MODEL_RETRY_BACKOFF_FACTOR = "VELA_MODEL_RETRY_BACKOFF_FACTOR";
const ENV_MODEL_RETRY_MAX_DELAY_MS = "VELA_MODEL_RETRY_MAX_DELAY_MS";

const DEFAULT_RETRY_OPTIONS: ResolvedRetryOptions = {
  backoffFactor: DEFAULT_RETRY_BACKOFF_FACTOR,
  baseDelayMs: DEFAULT_RETRY_BASE_DELAY_MS,
  jitter: true,
  // maxAttempts 含首次请求；env / 配置名暴露的是重试次数（ZCode 同语义）。
  maxAttempts: DEFAULT_MAX_RETRIES + 1,
  maxDelayMs: DEFAULT_RETRY_MAX_DELAY_MS,
};

/** 外部给定的等待（Retry-After）之上追加的正向抖动：最多等待的 20%，且不超过 5 秒。 */
const RETRY_WAIT_JITTER_RATIO = 0.2;
const RETRY_WAIT_JITTER_MAX_MS = 5_000;

export function retryWaitJitterSpreadMs(waitMs: number): number {
  if (!Number.isFinite(waitMs) || waitMs <= 0) return 0;
  return Math.min(waitMs * RETRY_WAIT_JITTER_RATIO, RETRY_WAIT_JITTER_MAX_MS);
}

export function resolveRetryOptions(
  options: ModelRetryOptions | undefined,
  env: Record<string, string | undefined>,
): ResolvedRetryOptions {
  const envOptions = readRetryOptionsFromEnv(env);
  return {
    backoffFactor: normalizePositiveNumber(
      options?.backoffFactor,
      normalizePositiveNumber(
        envOptions.backoffFactor,
        DEFAULT_RETRY_OPTIONS.backoffFactor,
      ),
    ),
    baseDelayMs: normalizeNonNegativeInteger(
      options?.baseDelayMs,
      normalizeNonNegativeInteger(
        envOptions.baseDelayMs,
        DEFAULT_RETRY_OPTIONS.baseDelayMs,
      ),
    ),
    jitter: options?.jitter ?? DEFAULT_RETRY_OPTIONS.jitter,
    maxAttempts: normalizePositiveInteger(
      options?.maxAttempts,
      normalizePositiveInteger(
        envOptions.maxAttempts,
        DEFAULT_RETRY_OPTIONS.maxAttempts,
      ),
    ),
    maxDelayMs: normalizeNonNegativeInteger(
      options?.maxDelayMs,
      normalizeNonNegativeInteger(
        envOptions.maxDelayMs,
        DEFAULT_RETRY_OPTIONS.maxDelayMs,
      ),
    ),
  };
}

function readRetryOptionsFromEnv(
  env: Record<string, string | undefined>,
): ModelRetryOptions {
  const maxRetries = parseNonNegativeInteger(env[ENV_MODEL_RETRY_MAX_RETRIES]);
  return {
    backoffFactor: parsePositiveNumber(env[ENV_MODEL_RETRY_BACKOFF_FACTOR]),
    baseDelayMs: parseNonNegativeInteger(env[ENV_MODEL_RETRY_BASE_DELAY_MS]),
    maxAttempts: maxRetries === undefined ? undefined : maxRetries + 1,
    maxDelayMs: parseNonNegativeInteger(env[ENV_MODEL_RETRY_MAX_DELAY_MS]),
  };
}

function parseNonNegativeInteger(
  value: string | undefined,
): number | undefined {
  if (value === undefined || value.trim().length === 0) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return undefined;
  return Math.floor(parsed);
}

function parsePositiveNumber(value: string | undefined): number | undefined {
  if (value === undefined || value.trim().length === 0) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return parsed;
}

function normalizePositiveInteger(
  value: number | undefined,
  fallback: number,
): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(1, Math.floor(value));
}

function normalizePositiveNumber(
  value: number | undefined,
  fallback: number,
): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return value;
}

function normalizeNonNegativeInteger(
  value: number | undefined,
  fallback: number,
): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(0, Math.floor(value));
}

/** Retry-After 的合理上限：provider 会返回几十秒到数分钟的合法限流等待，旧 60s 上限会把它们退化为本地短退避。 */
const MAX_REASONABLE_RETRY_AFTER_MS = 5 * 60_000;

export function calculateRetryDelay(
  retry: ResolvedRetryOptions,
  attempt: number,
  retryAfterMs?: number,
): number {
  const uncapped =
    retry.baseDelayMs * retry.backoffFactor ** Math.max(0, attempt - 1);
  const capped = Math.min(uncapped, retry.maxDelayMs);
  if (isReasonableRetryAfterMs(retryAfterMs, uncapped)) {
    // 同一时刻被限流的一批请求拿到同一个 retry-after：不加抖动会在同一毫秒一起醒来、
    // 再一起撞上限流（ZCode 2026-10 线上 1302 风暴）。抖动只往后加，绝不早于
    // provider 要求的时间。
    if (!retry.jitter) return retryAfterMs;
    return (
      retryAfterMs +
      Math.round(Math.random() * retryWaitJitterSpreadMs(retryAfterMs))
    );
  }

  if (!retry.jitter || capped === 0) {
    return capped;
  }

  return Math.round(capped * (0.5 + Math.random() * 0.5));
}

function isReasonableRetryAfterMs(
  value: number | undefined,
  exponentialDelayMs: number,
): value is number {
  return (
    value !== undefined &&
    Number.isFinite(value) &&
    value >= 0 &&
    (value <= MAX_REASONABLE_RETRY_AFTER_MS || value < exponentialDelayMs)
  );
}

export async function sleep(
  delayMs: number,
  abortSignal?: AbortSignal,
): Promise<void> {
  if (delayMs <= 0) {
    if (abortSignal?.aborted) {
      throw createAbortError(abortSignal);
    }
    return;
  }

  await new Promise<void>((resolve, reject) => {
    if (abortSignal?.aborted) {
      reject(createAbortError(abortSignal));
      return;
    }

    const timeout = setTimeout(resolve, delayMs);
    const onAbort = () => {
      clearTimeout(timeout);
      reject(createAbortError(abortSignal));
    };
    abortSignal?.addEventListener("abort", onAbort, { once: true });
  });
}

function createAbortError(abortSignal?: AbortSignal): Error {
  const reason = abortSignal?.reason;
  if (reason instanceof Error) {
    return reason;
  }
  const error = new Error("The model request was cancelled.");
  error.name = "AbortError";
  return error;
}

// ---------------------------------------------------------------------------
// 失败检查（ZCode failure-inspection.ts 的子集）
// ---------------------------------------------------------------------------

/** AI SDK 的 RetryError 把真实失败包在 lastError 里；分类前必须先解包。 */
export function unwrapRetryError(error: unknown): unknown {
  if (RetryError.isInstance(error)) {
    return error.lastError ?? error;
  }
  return error;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

function numberProperty(
  record: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function stringProperty(
  record: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function markSeen(value: unknown, seen: WeakSet<object>): boolean {
  if (value === null || typeof value !== "object") {
    return false;
  }
  if (seen.has(value)) {
    return true;
  }
  seen.add(value);
  return false;
}

export function getStatusCode(error: unknown): number | undefined {
  return getStatusCodeFromError(error, new WeakSet<object>());
}

function getStatusCodeFromError(
  error: unknown,
  seen: WeakSet<object>,
): number | undefined {
  if (markSeen(error, seen)) {
    return undefined;
  }

  if (APICallError.isInstance(error)) {
    const statusCode = error.statusCode;
    if (statusCode !== undefined) {
      return statusCode;
    }
  }

  const record = asRecord(error);
  const statusCode =
    numberProperty(record, "statusCode") ?? numberProperty(record, "status");
  if (statusCode !== undefined) {
    return statusCode;
  }

  const response = asRecord(record.response);
  const responseStatus =
    numberProperty(response, "status") ??
    numberProperty(response, "statusCode");
  if (responseStatus !== undefined) {
    return responseStatus;
  }

  const cause = record.cause;
  return cause && cause !== error
    ? getStatusCodeFromError(cause, seen)
    : undefined;
}

export function getResponseHeaders(
  error: unknown,
): Record<string, string> | undefined {
  return getResponseHeadersFromError(error, new WeakSet<object>());
}

function getResponseHeadersFromError(
  error: unknown,
  seen: WeakSet<object>,
): Record<string, string> | undefined {
  if (markSeen(error, seen)) {
    return undefined;
  }

  if (APICallError.isInstance(error)) {
    const headers = asStringRecord(error.responseHeaders);
    if (headers) {
      return headers;
    }
  }

  const record = asRecord(error);
  const headers =
    asStringRecord(record.responseHeaders) ?? asStringRecord(record.headers);
  if (headers) {
    return headers;
  }

  const response = asRecord(record.response);
  const responseHeaders = asStringRecord(response.headers);
  if (responseHeaders) {
    return responseHeaders;
  }

  const cause = record.cause;
  return cause && cause !== error
    ? getResponseHeadersFromError(cause, seen)
    : undefined;
}

function asStringRecord(value: unknown): Record<string, string> | undefined {
  if (value === null || typeof value !== "object") {
    return undefined;
  }

  const entries = Object.entries(value as Record<string, unknown>).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string",
  );
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
}

export function getErrorCode(error: unknown): string | undefined {
  return getErrorCodeFromError(error, new WeakSet<object>());
}

function getErrorCodeFromError(
  error: unknown,
  seen: WeakSet<object>,
): string | undefined {
  if (markSeen(error, seen)) {
    return undefined;
  }

  const record = asRecord(error);
  const code = stringProperty(record, "code");
  if (code) {
    return code;
  }

  const cause = record.cause;
  if (cause && cause !== error) {
    return getErrorCodeFromError(cause, seen);
  }

  return undefined;
}

export function isAbortFailure(
  error: unknown,
  abortSignal?: AbortSignal,
): boolean {
  if (abortSignal?.aborted) {
    return true;
  }
  const record = asRecord(error);
  return (
    stringProperty(record, "name") === "AbortError" ||
    stringProperty(record, "code") === "ABORT_ERR"
  );
}

export function isTimeoutFailure(
  error: unknown,
  code?: string,
  statusCode?: number,
): boolean {
  if (statusCode === 408) {
    return true;
  }

  const normalizedCode = code?.toUpperCase();
  if (
    normalizedCode === "ETIMEDOUT" ||
    normalizedCode === "ETIMEOUT" ||
    normalizedCode === "UND_ERR_CONNECT_TIMEOUT" ||
    normalizedCode === "UND_ERR_HEADERS_TIMEOUT" ||
    normalizedCode === "UND_ERR_BODY_TIMEOUT"
  ) {
    return true;
  }

  const name = stringProperty(asRecord(error), "name")?.toLowerCase();
  return name === "timeouterror" || name === "timeout_error";
}

export function isProxyFailure(code?: string): boolean {
  return code?.toUpperCase().includes("PROXY") ?? false;
}

export function isNetworkFailure(code?: string): boolean {
  const normalized = code?.toUpperCase();
  return (
    normalized === "ECONNRESET" ||
    normalized === "ECONNREFUSED" ||
    normalized === "EAI_AGAIN" ||
    normalized === "ENOTFOUND" ||
    normalized === "ENETUNREACH" ||
    normalized === "EHOSTUNREACH" ||
    normalized === "UND_ERR_SOCKET" ||
    normalized === "UND_ERR_CONNECT_TIMEOUT"
  );
}

export function isProviderMarkedRetryable(error: unknown): boolean {
  if (APICallError.isInstance(error)) {
    return error.isRetryable;
  }

  const retryable = asRecord(error).isRetryable;
  return typeof retryable === "boolean" ? retryable : false;
}

export function parseRetryAfterMs(
  headers?: Record<string, string>,
): number | undefined {
  if (!headers) {
    return undefined;
  }
  // 部分 provider 会同时返回 retry-after 和 x-should-retry=false；
  // 此时 retry-after 只能作为诊断信息，不能驱动等待（ZCode 同判定）。
  if (isShouldRetryHeaderFalse(headers)) {
    return undefined;
  }

  const retryAfterMs = parseNumericHeaderMs(
    findHeaderValue(headers, "retry-after-ms"),
  );
  if (retryAfterMs !== undefined) {
    return retryAfterMs;
  }

  const value = findHeaderValue(headers, "retry-after")?.trim();
  if (!value) {
    return undefined;
  }

  const seconds = Number(value);
  if (Number.isFinite(seconds)) {
    return Math.max(0, Math.round(seconds * 1000));
  }

  const timestamp = Date.parse(value);
  if (Number.isFinite(timestamp)) {
    return Math.max(0, timestamp - Date.now());
  }

  return undefined;
}

function findHeaderValue(
  headers: Record<string, string>,
  name: string,
): string | undefined {
  return Object.entries(headers).find(
    ([key]) => key.toLowerCase() === name,
  )?.[1];
}

function isShouldRetryHeaderFalse(headers: Record<string, string>): boolean {
  const value = findHeaderValue(headers, "x-should-retry")
    ?.trim()
    .toLowerCase();
  return value === "false" || value === "0";
}

function parseNumericHeaderMs(value: string | undefined): number | undefined {
  if (!value) {
    return undefined;
  }
  const milliseconds = Number(value.trim());
  return Number.isFinite(milliseconds)
    ? Math.max(0, Math.round(milliseconds))
    : undefined;
}

export function isContextExceededFailure(error: unknown): boolean {
  return hasContextExceededSignal(error, new WeakSet<object>());
}

function hasContextExceededSignal(
  error: unknown,
  seen: WeakSet<object>,
): boolean {
  if (markSeen(error, seen)) {
    return false;
  }

  const record = asRecord(error);
  const responseBody = getApiCallResponseBody(error);
  if (
    isContextExceededCode(stringProperty(record, "code")) ||
    isContextExceededCode(stringProperty(record, "providerCode")) ||
    isContextExceededCode(standardResponseBodyCode(responseBody)) ||
    isContextExceededMessage(stringProperty(record, "message")) ||
    isContextExceededMessage(standardResponseBodyMessage(responseBody))
  ) {
    return true;
  }

  const cause = record.cause;
  return cause && cause !== error
    ? hasContextExceededSignal(cause, seen)
    : false;
}

function isContextExceededCode(value: string | undefined): boolean {
  const code = value?.toLowerCase();
  return (
    code === "context_length_exceeded" ||
    code === "context_window_exceeded" ||
    code === "model_context_exceeded" ||
    code === "model_context_window_exceeded"
  );
}

function isContextExceededMessage(value: string | undefined): boolean {
  const message = value?.toLowerCase();
  if (!message) return false;

  return (
    message === "model_context_window_exceeded" ||
    (message.includes("context") && message.includes("exceed")) ||
    // 部分 OpenAI-compatible provider 只在 invalid_request 文本中报告
    // maximum context length 和 token 统计，不会在文案中包含 exceeded。
    (message.includes("maximum context length") &&
      message.includes("tokens") &&
      (message.includes("requested") || message.includes("resulted"))) ||
    // 官方 provider 的这些文案都明确指向输入超过上下文窗口；
    // 保持短语级匹配，避免把通用 400/422 或 max_tokens 参数错误归为超窗。
    message.includes("prompt is too long") ||
    (message.includes("input token count") &&
      message.includes("exceed") &&
      message.includes("maximum number of tokens allowed")) ||
    message.includes("range of input length should be") ||
    (message.includes("total message token length") &&
      message.includes("exceed") &&
      message.includes("model limit"))
  );
}

function standardResponseBodyCode(body: unknown): string | undefined {
  const record = asRecord(body);
  const nestedError = asRecord(record.error);
  return stringProperty(nestedError, "code") ?? stringProperty(record, "code");
}

function standardResponseBodyMessage(body: unknown): string | undefined {
  const record = asRecord(body);
  const nestedError = asRecord(record.error);
  return (
    stringProperty(nestedError, "message") ?? stringProperty(record, "message")
  );
}

function getApiCallResponseBody(error: unknown): unknown {
  if (!APICallError.isInstance(error)) {
    return undefined;
  }

  const { responseBody } = error;
  if (typeof responseBody === "string") {
    try {
      return JSON.parse(responseBody) as unknown;
    } catch {
      return undefined;
    }
  }

  return responseBody;
}

// ---------------------------------------------------------------------------
// 分类器（ZCode failure-classifier.ts 的主链路，不含 ZCode 专属基础设施分支）
// ---------------------------------------------------------------------------

export function classifyModelFailure(
  error: unknown,
  abortSignal?: AbortSignal,
): ClassifiedModelFailure {
  const unwrapped = unwrapRetryError(error);
  const statusCode = getStatusCode(unwrapped);
  const code = getErrorCode(unwrapped);
  const headers = getResponseHeaders(unwrapped);
  const retryAfterMs = parseRetryAfterMs(headers);
  const message =
    unwrapped instanceof Error ? unwrapped.message : String(unwrapped);

  if (isAbortFailure(unwrapped, abortSignal)) {
    return {
      code: ModelErrorCode.ModelRequestCancelled,
      message,
      reason: ModelFailureReason.Cancelled,
      retryReason: ModelRetryReason.NetworkError,
      retryable: false,
      statusCode,
    };
  }

  if (isContextExceededFailure(unwrapped)) {
    return {
      code: ModelErrorCode.ModelContextExceeded,
      message,
      reason: ModelFailureReason.ContextExceeded,
      retryReason: ModelRetryReason.NetworkError,
      retryable: false,
      statusCode,
    };
  }

  if (isTimeoutFailure(unwrapped, code, statusCode)) {
    return {
      code: ModelErrorCode.ModelRequestTimeout,
      message,
      reason: ModelFailureReason.Timeout,
      retryReason: ModelRetryReason.Timeout,
      retryable: true,
      retryAfterMs,
      statusCode,
    };
  }

  if (statusCode === 429) {
    return {
      code: ModelErrorCode.ModelRateLimited,
      message,
      reason: ModelFailureReason.RateLimited,
      retryReason: ModelRetryReason.RateLimited,
      retryable: true,
      retryAfterMs,
      statusCode,
    };
  }

  if (statusCode === 529) {
    return {
      code: ModelErrorCode.ModelRequestFailed,
      message,
      reason: ModelFailureReason.ProviderOverloaded,
      retryReason: ModelRetryReason.ProviderOverloaded,
      retryable: true,
      retryAfterMs,
      statusCode,
    };
  }

  if (statusCode === 401 || statusCode === 403) {
    return {
      code: ModelErrorCode.ProviderNotConfigured,
      message,
      reason: ModelFailureReason.AuthFailed,
      retryReason: ModelRetryReason.AuthRefresh,
      retryable: false,
      statusCode,
    };
  }

  if (statusCode === 404) {
    return {
      code: ModelErrorCode.ModelNotFound,
      message,
      reason: ModelFailureReason.InvalidRequest,
      retryReason: ModelRetryReason.NetworkError,
      retryable: false,
      statusCode,
    };
  }

  if (statusCode === 400 || statusCode === 422) {
    return {
      code: ModelErrorCode.InvalidModelRequest,
      message,
      reason: ModelFailureReason.InvalidRequest,
      retryReason: ModelRetryReason.NetworkError,
      retryable: false,
      statusCode,
    };
  }

  if (statusCode !== undefined && statusCode >= 500) {
    return {
      code: ModelErrorCode.ModelRequestFailed,
      message,
      reason: ModelFailureReason.ServerError,
      retryReason: ModelRetryReason.ServerError,
      retryable: true,
      retryAfterMs,
      statusCode,
    };
  }

  if (isProxyFailure(code)) {
    return {
      code: ModelErrorCode.ModelRequestFailed,
      message,
      reason: ModelFailureReason.ProxyError,
      retryReason: ModelRetryReason.NetworkError,
      retryable: true,
      retryAfterMs,
      statusCode,
    };
  }

  if (isNetworkFailure(code)) {
    return {
      code: ModelErrorCode.ModelRequestFailed,
      message,
      reason: ModelFailureReason.NetworkError,
      retryReason: ModelRetryReason.NetworkError,
      retryable: true,
      retryAfterMs,
      statusCode,
    };
  }

  const retryable = isProviderMarkedRetryable(unwrapped);
  return {
    code: ModelErrorCode.ModelRequestFailed,
    message,
    reason: retryable
      ? ModelFailureReason.ServerError
      : ModelFailureReason.Unknown,
    retryReason: retryable
      ? ModelRetryReason.ServerError
      : ModelRetryReason.NetworkError,
    retryable,
    retryAfterMs,
    statusCode,
  };
}

/**
 * 归一化的模型请求错误：把分类结果挂在 Error 实例上（ZCode
 * `AiSdkModelAdapterError` + `passthroughKeys` 同职责），runtime 与 RPC 层
 * 才能读到 retryable / statusCode / retryAfterMs，而不是只拿到一串 message。
 */
export class ModelRequestError extends Error {
  readonly failure: ClassifiedModelFailure;

  constructor(error: unknown, failure: ClassifiedModelFailure) {
    super(failure.message);
    this.name = "ModelRequestError";
    // 保留原始失败作为 cause：诊断对话框沿 cause 链展示完整链路（Vela
    // `model-error-classify.ts` 的 collectMessages 同样消费它）。
    this.cause = error;
    this.failure = failure;
  }
}
