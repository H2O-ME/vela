import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { createAnthropic } from "@ai-sdk/anthropic";
import { streamText, jsonSchema, type LanguageModel, type ModelMessage, type ToolSet } from "ai";
import type { ModelProvider, StreamChatParams, StreamEvent } from "@vela/agent-core";
import { toModelMessages } from "./messages.js";

/**
 * 基于 Vercel AI SDK 的 Provider 实现。
 *
 * 选择 AI SDK 的理由与 ZCode 一致：它把各家 API 的差异（工具调用格式、
 * reasoning 字段、usage 统计）收敛成同一套流事件，从而让 Agent loop
 * 完全不需要知道对面是哪一家。ZCode 在 `adapters/src/model` 里对 AI SDK
 * 又叠了一层重试/安全/审计；Vela 目前只需要"正确地把流事件翻译出来"，
 * 这层复杂度等真实运维需求出现再补。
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

export function createModelProvider(input: ProviderCreateInput): ModelProvider {
  const model = resolveLanguageModel(input);

  return {
    id: input.providerId,
    modelId: input.modelId,
    streamChat: (params) => streamModel(model, params),
  };
}

function resolveLanguageModel(input: ProviderCreateInput): LanguageModel {
  if (input.kind === "anthropic") {
    const anthropic = createAnthropic({
      baseURL: normalizeAnthropicBaseUrl(input.baseUrl ?? DEFAULT_ANTHROPIC_BASE_URL),
      apiKey: input.apiKey ?? undefined,
    });
    return anthropic(input.modelId);
  }

  const compatible = createOpenAICompatible({
    name: input.providerId,
    baseURL: input.baseUrl ?? DEFAULT_OPENAI_BASE_URL,
    apiKey: input.apiKey ?? undefined,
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
): AsyncIterable<StreamEvent> {
  const result = streamText({
    model,
    system: params.systemPrompt,
    messages: toModelMessages(params.messages) as ModelMessage[],
    tools: buildToolSet(params),
    // 重试由上层决定；这里重试会让工具调用可能被重复执行。
    maxRetries: 0,
    abortSignal: params.signal,
  });

  for await (const chunk of result.fullStream) {
    if (params.signal.aborted) return;

    switch (chunk.type) {
      case "text-delta":
        if (chunk.text) yield { type: "text.delta", text: chunk.text };
        break;

      case "reasoning-delta":
        if (chunk.text) yield { type: "reasoning.delta", text: chunk.text };
        break;

      case "tool-input-start":
        yield { type: "toolCall.start", toolCallId: chunk.id, toolName: chunk.toolName };
        break;

      case "tool-input-delta":
        yield { type: "toolCall.delta", toolCallId: chunk.id, inputTextDelta: chunk.delta };
        break;

      case "tool-input-end":
        yield { type: "toolCall.end", toolCallId: chunk.id };
        break;

      case "tool-call":
        // SDK 给出的最终对象：包含校验/修复后的 input，作为定稿依据。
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
        yield {
          type: "usage",
          inputTokens: chunk.totalUsage?.inputTokens ?? null,
          outputTokens: chunk.totalUsage?.outputTokens ?? null,
        };
        yield { type: "finish", reason: mapFinishReason(chunk.finishReason) };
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
}

function abortError(): Error {
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
}

function mapFinishReason(
  reason: string | undefined,
): "stop" | "toolUse" | "length" | "error" | "content-filter" {
  if (reason === "tool-calls") return "toolUse";
  if (reason === "length") return "length";
  if (reason === "content-filter") return "content-filter";
  if (reason === "error") return "error";
  return "stop";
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
