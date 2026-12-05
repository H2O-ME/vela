import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { createAnthropic } from "@ai-sdk/anthropic";
import {
  streamText,
  jsonSchema,
  type LanguageModel,
  type ModelMessage,
  type ToolSet,
} from "ai";
import type {
  FinishReason,
  ModelProvider,
  StreamChatParams,
  StreamEvent,
} from "@vela/agent-core";
import { toModelMessages } from "./messages.js";
import {
  applyReasoningLevelToBody,
  toReasoningApiKind,
} from "./reasoningMap.js";
import {
  classifyModelFailure,
  ModelFailureReason,
  resolveRetryOptions,
  type ModelRetryOptions,
  type ResolvedRetryOptions,
} from "./retry.js";
import { createRetryableStream } from "./stream-retry.js";
import type { CloudModelSetupResult } from "@vela/shared";

/**
 * 基于 Vercel AI SDK 的 Provider 实现。
 *
 * 选择 AI SDK 的理由与 ZCode 一致：它把各家 API 的差异（工具调用格式、
 * reasoning 字段、usage 统计）收敛成同一套流事件，从而让 Agent loop
 * 完全不需要知道对面是哪一家。重试与失败分类照 ZCode `adapters/src/model`
 * 由本层统一负责（`retry.ts` / `stream-retry.ts`）：AI SDK 内部重试关闭，
 * 它拿不到 Retry-After，也区分不了"值得重试的瞬态失败"与确定性失败。
 *
 * 凭证生命周期：由调用方在每次执行时传入，Provider 实例不缓存 apiKey，
 * 因此用户在设置里换了密钥后，下一次请求立即生效。
 */

export interface ProviderCreateInput {
  providerId: string;
  modelId: string;
  baseUrl: string | null;
  apiKey: string | null;
  kind: string;
  /** 推理档位（ZCode ModelSelection.options.reasoningLevel）；缺席=不注入请求字段。 */
  reasoningLevel?: string;
  /** 重试预算；缺省读 VELA_MODEL_RETRY_* 环境变量，再回落 ZCode 同款默认档。 */
  retry?: ModelRetryOptions;
}

const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1";
const DEFAULT_ANTHROPIC_BASE_URL = "https://api.anthropic.com/v1";

/**
 * Anthropic 的 baseURL 必须包含 `/v1`。
 *
 * SDK 会在此基础上拼 `/messages`；用户填 `https://api.anthropic.com`
 * （官方文档里的 host）时，请求会打到 `/messages` 而不是 `/v1/messages`，直接 404。
 * ZCode `model-execution.ts` 同样做了这个归一化。
 */
function normalizeAnthropicBaseUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, "");
  return trimmed.endsWith("/v1") ? trimmed : trimmed + "/v1";
}

/** 检查已保存密钥时使用 SDK 实际访问的地址，防止改地址后沿用旧凭据。 */
export function modelBaseUrl(kind: string, baseUrl: string | null): string {
  const configured = baseUrl?.trim();
  return kind === "anthropic"
    ? normalizeAnthropicBaseUrl(configured || DEFAULT_ANTHROPIC_BASE_URL)
    : (configured || DEFAULT_OPENAI_BASE_URL).replace(/\/+$/, "");
}

type ProbeFailure = Extract<CloudModelSetupResult, { ok: false }>["reason"];

/** 用一次不含工具和项目内容的流式请求验证配置，避免自动重试延长设置向导的等待。 */
export async function probeCloudModel(input: ProviderCreateInput): Promise<ProbeFailure | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  let receivedResponse = false;
  try {
    const model = resolveLanguageModel(input, async (url, init) => {
      const response = await fetchFromConfiguredEndpoint(url, init);
      receivedResponse = true;
      return response;
    });
    const response = streamText({
      model,
      prompt: "Reply with just the word OK.",
      maxRetries: 0,
      abortSignal: controller.signal,
      // 供应商的错误正文可能回显凭据，设置向导只接收分类后的错误码。
      onError: () => {},
    });
    for await (const part of response.fullStream) {
      if (part.type === "error") throw part.error;
      if (part.type === "text-delta" && part.text.trim()) return null;
    }
    return controller.signal.aborted ? "timeout" : "response";
  } catch (error) {
    const failure = classifyModelFailure(error, controller.signal);
    if (controller.signal.aborted || failure.reason === ModelFailureReason.Timeout) return "timeout";
    if (failure.statusCode === 401) return "authentication";
    if (failure.statusCode === 403) return "permission";
    if (failure.statusCode === 429) return "rate-limit";
    if (failure.statusCode === 404 || failure.statusCode === 400) return "model";
    if (failure.statusCode && failure.statusCode >= 500) return "service";
    return receivedResponse ? "response" : "network";
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

export function createModelProvider(input: ProviderCreateInput): ModelProvider {
  // 照 ZCode：档位在 Model 绑定期确定（编译一次），请求期按它改写 body。
  // Vela 用 fetch 中间件承载同一职责（model-option-map-fetch 等价物）。
  const reasoningFetch = createReasoningFetch(
    input.reasoningLevel,
    toReasoningApiKind(input.kind),
  );
  const model = resolveLanguageModel(input, reasoningFetch);
  // 重试档位在 Provider 构造时解析一次（env 只在 Host 进程读一次）；
  // ZCode 的 resolveAiSdkModelRetryOptions 同样在请求装配时定型。
  const retry: ResolvedRetryOptions = resolveRetryOptions(
    input.retry,
    process.env,
  );

  return {
    id: input.providerId,
    modelId: input.modelId,
    streamChat: (params) => streamModel(model, params, retry),
  };
}

/** 照 ZCode `createModelOptionMapFetch`：在 fetch 层解析 JSON body、注入档位字段。 */
/** fetch 中间件的入参形状（与 AI SDK 的 FetchFunction 兼容，避免直接依赖其内部类型）。 */
type ReasoningFetch = (
  input: Parameters<typeof globalThis.fetch>[0],
  init?: RequestInit,
) => Promise<Response>;

const fetchFromConfiguredEndpoint: ReasoningFetch = (url, init) =>
  fetch(url, { ...init, redirect: "error" });

function createReasoningFetch(
  level: string | undefined,
  apiKind: ReturnType<typeof toReasoningApiKind>,
): ReasoningFetch {
  if (!level) return fetchFromConfiguredEndpoint;
  return async (input, init) => {
    const body = init?.body;
    // 非字符串 body（流式/二进制）fail-closed：不静默丢档位（ZCode 同语义）。
    if (typeof body !== "string") {
      throw new Error("reasoning map requires a JSON string request body");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      throw new Error("reasoning map requires a valid JSON request body");
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("reasoning map requires a JSON object request body");
    }
    const patched = applyReasoningLevelToBody(
      parsed as Record<string, unknown>,
      apiKind,
      level,
    );
    return fetchFromConfiguredEndpoint(input, { ...init, body: JSON.stringify(patched) });
  };
}

function resolveLanguageModel(
  input: ProviderCreateInput,
  reasoningFetch: ReasoningFetch,
): LanguageModel {
  if (input.kind === "anthropic") {
    if (!input.apiKey) throw new Error("请先在模型设置中填写此供应商的 API Key。");
    const anthropic = createAnthropic({
      baseURL: modelBaseUrl(input.kind, input.baseUrl),
      apiKey: input.apiKey,
      fetch: reasoningFetch,
    });
    return anthropic(input.modelId);
  }

  const compatible = createOpenAICompatible({
    name: input.providerId,
    baseURL: modelBaseUrl(input.kind, input.baseUrl),
    apiKey: input.apiKey ?? undefined,
    fetch: reasoningFetch,
  });
  return compatible(input.modelId);
}

/**
 * 流翻译：把 AI SDK 的 fullStream 映射为 Vela 的中立 StreamEvent。
 *
 * 放在唯一一处而不是各 Provider 内部：我们的 ChatMessage 是厂商中立的，
 * 所有 Provider 都必须先转成同一种 ModelMessage；如果分散实现，很容易出现
 * "某家 Provider 忘记带 tool_call_id"这类只在特定模型上复现的 bug。
 */
async function* streamModel(
  model: LanguageModel,
  params: StreamChatParams,
  retry: ResolvedRetryOptions,
): AsyncIterable<StreamEvent> {
  // attempt 循环在 createRetryableStream：前奏缓冲 + 空补全重试 + 退避。
  // SDK 的内部重试必须保持 0 —— 它不知道我们的前奏缓冲边界，会在已下发
  // 增量后悄悄重发请求，造成事件重复。
  yield* createRetryableStream(() => streamOnce(model, params), {
    retry,
    signal: params.signal,
  });
}

async function* streamOnce(
  model: LanguageModel,
  params: StreamChatParams,
): AsyncIterable<StreamEvent> {
  const result = streamText({
    model,
    system: params.systemPrompt,
    messages: toModelMessages(params.messages) as ModelMessage[],
    tools: buildToolSet(params),
    // fullStream 会把错误交给 Host 脱敏并记录，避免 SDK 先输出原始响应。
    onError: () => {},
    maxRetries: 0,
    abortSignal: params.signal,
    // 压缩摘要等场景需要按上下文窗口放大输出上限；普通请求不传，
    // 让 SDK / 模型用默认值（ZCode capCompactSummaryMaxOutputTokens 同职责）。
    ...(params.maxTokens !== undefined ? { maxOutputTokens: params.maxTokens } : {}),
  });

  const startedTools = new Set<string>();
  const finalizedTools = new Set<string>();
  let finished = false;
  for await (const chunk of result.fullStream) {
    if (params.signal.aborted) throw abortError();

    switch (chunk.type) {
      case "text-delta":
        if (chunk.text) yield { type: "text.delta", text: chunk.text };
        break;

      case "reasoning-delta":
        if (chunk.text) yield { type: "reasoning.delta", text: chunk.text };
        break;

      case "tool-input-start":
        startedTools.add(chunk.id);
        yield {
          type: "toolCall.start",
          toolCallId: chunk.id,
          toolName: chunk.toolName,
        };
        break;

      case "tool-input-delta":
        yield {
          type: "toolCall.delta",
          toolCallId: chunk.id,
          inputTextDelta: chunk.delta,
        };
        break;

      case "tool-input-end":
        yield { type: "toolCall.end", toolCallId: chunk.id };
        break;

      case "tool-call":
        // SDK 给出的最终对象：包含校验/修复后的 input，作为定稿依据。
        if (chunk.invalid || finalizedTools.has(chunk.toolCallId)) {
          throw new Error("模型返回了无效或重复的工具调用，本次工具未执行。");
        }
        if (!startedTools.has(chunk.toolCallId)) {
          yield { type: "toolCall.start", toolCallId: chunk.toolCallId, toolName: chunk.toolName };
          startedTools.add(chunk.toolCallId);
        }
        finalizedTools.add(chunk.toolCallId);
        yield {
          type: "toolCall.input",
          toolCallId: chunk.toolCallId,
          input: chunk.input,
        };
        break;

      case "abort":
        // Stop 落在流中：必须显式抛出，否则收尾路径会把本轮记为 completed。
        throw abortError();

      case "finish":
        finished = true;
        if (startedTools.size !== finalizedTools.size) {
          throw new Error("模型在工具参数确认前结束了响应，本次工具未执行。");
        }
        yield {
          type: "usage",
          inputTokens: chunk.totalUsage?.inputTokens ?? null,
          outputTokens: chunk.totalUsage?.outputTokens ?? null,
        };
        yield { type: "finish", reason: mapFinishReason(chunk.finishReason, chunk.rawFinishReason, startedTools.size > 0) };
        break;

      case "error":
        // 错误必须转成异常抛出，而不是伪造一个 finish：
        // 上层需要区分"正常结束"与"网络/鉴权失败"来决定是否写错误行。
        throw toStreamError(chunk.error);

      default:
        // 其余 chunk（start / start-step / finish-step / raw / source …）
        // 对 Vela 的行模型没有直接语义，忽略即可。
        break;
    }
  }

  // 生成器可能因 abort 静默结束（不产生 abort chunk 的实现）；收尾前再确认一次。
  if (params.signal.aborted) throw abortError();
  if (!finished) throw new Error("模型响应意外中断，未收到结束标记。");
}

function abortError(): Error {
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
}

function mapFinishReason(
  reason: string | undefined,
  raw: string | undefined,
  hasToolCalls: boolean,
): FinishReason {
  const original = raw?.trim().toLowerCase();
  if (original === "refusal" || original === "sensitive" || original === "content_filter") return "content-filter";
  if (original === "context_window_exceeded" || original === "model_context_window_exceeded" || original === "context_length_exceeded") {
    throw new Error("model_context_window_exceeded");
  }
  if (reason === "stop") return "stop";
  if (reason === "tool-calls") return "toolUse";
  if (reason === "length") return "length";
  if (reason === "content-filter") return "content-filter";
  // 部分兼容网关在 OpenAI 格式的响应中保留 Anthropic 的原始结束原因，SDK 统一归为 other。
  // 这些文本结束标志只足以确认回答完成；不能据此执行同一响应里夹带的工具调用。
  if (reason === "other") {
    if (!hasToolCalls && (original === "end_turn" || original === "stop_sequence")) return "stop";
    if (original === "max_tokens") return "length";
  }
  return "error";
}

function toStreamError(error: unknown): Error {
  if (error instanceof Error) return error;
  return new Error(typeof error === "string" ? error : JSON.stringify(error));
}

/**
 * 把中立的 ToolSchema 转成 AI SDK 的 ToolSet。
 *
 * execute 故意省略：SDK 只负责"声明工具并产出调用意图"，实际执行由
 * Vela 的 Agent loop 在授权之后完成。若在这里提供 execute，
 * AI SDK 会自动执行工具，绕过我们的权限裁决——这是必须避免的。
 */
function buildToolSet(params: StreamChatParams): ToolSet {
  const tools: ToolSet = {};
  for (const tool of params.tools) {
    tools[tool.name] = {
      description: tool.description,
      inputSchema: jsonSchema(tool.inputSchema),
    };
  }
  return tools;
}
