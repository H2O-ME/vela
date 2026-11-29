import type { DatabaseSync } from "node:sqlite";
import { OutputTokenLimitError } from "@vela/agent-core";

/**
 * Provider 模型类错误的分类（照 ZCode `runtime/helpers/model-errors.ts` 的
 * 标记集 + cause 链遍历）。
 *
 * 只做**纯函数分类**，不做重试决策；runtime 的 catch 用它把 raw error 翻译成
 * 结构化的 `SessionErrorInfo`，UI 才能区分"窗口超了"与"网络断了"。
 */

export interface ClassifiedModelError {
  /** `fault.*` 命名空间；与 `control.lastError.code` 的既有约定一致。 */
  code:
    | "fault.contextExceeded"
    | "fault.contentFilter"
    | "fault.outputLimit"
    | "fault.providerRequest";
  recoverable: boolean;
  message: string;
  /** cause 链上的底层报错（ZCode `SessionErrorInfo.detail` 同职责），单层错误时缺席。 */
  detail?: string;
}

/** 沿 cause 链向下找（ZCode 同样最多 6 层，防止环）。 */
function collectMessages(error: unknown, depth = 0): string[] {
  const messages: string[] = [];
  let current: unknown = error;
  for (
    let index = 0;
    index < 6 && current !== null && current !== undefined;
    index += 1
  ) {
    if (current instanceof Error) {
      messages.push(current.message);
      current = (current as Error & { cause?: unknown }).cause;
      continue;
    }
    if (typeof current === "string") {
      messages.push(current);
      break;
    }
    if (typeof current === "object") {
      const message = (current as { message?: unknown }).message;
      if (typeof message === "string") messages.push(message);
      break;
    }
    break;
  }
  return messages;
}

const CONTEXT_EXCEEDED_MARKERS = [
  "context_length_exceeded",
  "context window exceeded",
  "model_context_window_exceeded",
  "prompt is too long",
  "prompt_too_long",
  "maximum context length",
  "input length and `max_tokens` exceed context limit",
];

const CONTENT_FILTER_MARKERS = [
  "content_filter",
  "content management policy",
  "content filter",
  "safety system",
  "response was filtered",
];

function matchesAny(
  messages: readonly string[],
  markers: readonly string[],
): boolean {
  const haystack = messages.join("\n").toLowerCase();
  return markers.some((marker) => haystack.includes(marker));
}

export function classifyModelError(error: unknown): ClassifiedModelError {
  // 3 次续写仍被输出上限截断的确定终态（ZCode OUTPUT_TOKEN_LIMIT_ERROR_MESSAGE）；
  // 新一轮对话是正常的重试路径，因此 recoverable=true。
  if (error instanceof OutputTokenLimitError) {
    return {
      code: "fault.outputLimit",
      recoverable: true,
      message: error.message,
    };
  }

  const messages = collectMessages(error);
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "Unknown provider error";
  // cause 链的剩余层进 detail：banner 只显示首行摘要，详情对话框展示完整链路。
  const detail = messages.length > 1 ? messages.slice(1).join("\n") : undefined;

  if (matchesAny(messages, CONTEXT_EXCEEDED_MARKERS)) {
    return {
      code: "fault.contextExceeded",
      recoverable: true,
      message: raw,
      ...(detail ? { detail } : {}),
    };
  }
  if (matchesAny(messages, CONTENT_FILTER_MARKERS)) {
    // 内容过滤是模型输出的确定性结果，重试同样的输入不会变；
    // recoverable=false 让 UI 不显示无意义的重试入口（ZCode 同判定）。
    return {
      code: "fault.contentFilter",
      recoverable: false,
      message: raw,
      ...(detail ? { detail } : {}),
    };
  }
  return {
    code: "fault.providerRequest",
    recoverable: true,
    message: raw,
    ...(detail ? { detail } : {}),
  };
}
