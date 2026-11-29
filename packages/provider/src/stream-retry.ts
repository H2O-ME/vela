import type { StreamEvent } from "@vela/agent-core";
import {
  classifyModelFailure,
  calculateRetryDelay,
  isRetryableFailure,
  sleep,
  ModelRequestError,
  type ResolvedRetryOptions,
} from "./retry.js";

/**
 * 模型流的 attempt 循环（对齐 ZCode `runner-stream.ts` 的重试语义）。
 *
 * 三条规则照 ZCode：
 * 1. **前奏缓冲**（`stream-retry-boundary.ts`）：工具入参的 start/delta/end
 *    在"已提交边界"出现前只缓存不下发 —— 网络中断若发生在正文之前，
 *    丢弃这次尝试整体重发，UI 不会看到半截工具行。首个非空 text/reasoning
 *    delta、toolCall.input（入参定稿）任一出现即提交，之后不再重试
 *    （已下发的增量无法撤回）。
 * 2. **空补全重试**（`empty-completion-retry.ts` + `runner-diagnostics.ts`
 *    的 isZeroOutputModelCompletion）：finish 时无文本、无工具调用、无 usage
 *    且终止原因不是 stop/tool-calls/上下文超限/拒绝/内容过滤 → 重试一次。
 *    未提交时 usage / finish 一并持有，重试时不让上一次尝试的尾部泄漏到 UI。
 * 3. **预算与退避**（`retry-budget.ts` / `runner-retry.ts`）：maxAttempts 含
 *    首次；退避 2s→60s 指数 + 抖动，Retry-After 合理时优先。
 */

const EMPTY_COMPLETION_MAX_RETRIES = 1;

const EMPTY_COMPLETION_RETRY_EXCLUSIONS = new Set([
  // 上下文超限、拒绝和内容过滤已有明确原因；这三类结果直接交给上层，
  // 原样重试只会得到同样的确定性失败（ZCode 同集合）。
  "context_window_exceeded",
  "model_context_window_exceeded",
  "refusal",
  "content-filter",
  "content_filter",
  // GLM（MaaS）输出侧安全审核的终止原因，语义同 content_filter。
  "sensitive",
]);

export const EMPTY_COMPLETION_MESSAGE =
  "Model returned no text, no tool calls, and no usage before completing the turn.";

export interface StreamRetryOptions {
  retry: ResolvedRetryOptions;
  signal?: AbortSignal;
}

/**
 * 包一层 attempt 循环：`produce` 每次调用应产出一次全新的模型请求流
 * （重试必须重发请求，不能复用已失败的迭代器）。
 */
export async function* createRetryableStream(
  produce: () => AsyncIterable<StreamEvent>,
  options: StreamRetryOptions,
): AsyncIterable<StreamEvent> {
  const { retry, signal } = options;
  let emptyCompletionRetryCount = 0;

  for (let attempt = 1; ; attempt += 1) {
    const outcome = {
      committed: false,
      textChars: 0,
      reasoningChars: 0,
      toolCallCount: 0,
      usage: undefined as
        | { inputTokens: number | null; outputTokens: number | null }
        | undefined,
      finishReason: undefined as string | undefined,
    };
    // 前奏缓冲：提交前的工具入参事件暂存，重试时整体丢弃（ZCode
    // pendingRetrySafeEvents 同语义）。
    const pendingPrelude: StreamEvent[] = [];
    // 未提交时持有的 usage / finish（ZCode 的 empty-completion hold）。
    const pendingTail: StreamEvent[] = [];

    try {
      for await (const event of produce()) {
        switch (event.type) {
          case "text.delta":
          case "reasoning.delta": {
            // 空文本增量不是提交边界（ZCode：text.length === 0 视为前奏）；
            // Vela 的流翻译层本就过滤空 delta，这里兜底丢弃。
            if (event.text.length === 0) continue;
            if (!outcome.committed) {
              outcome.committed = true;
              // 首个提交事件把暂存的前奏按原序放行
              // （ZCode applyStreamEventsToRetryBoundary 同语义）。
              for (const prelude of pendingPrelude.splice(0)) {
                yield prelude;
              }
            }
            observe(event, outcome);
            yield event;
            break;
          }
          case "toolCall.start":
          case "toolCall.delta":
          case "toolCall.end":
            // 工具入参的流式三段是可丢弃前奏；toolCall.input（定稿）才是边界。
            // started 的调用计数照 ZCode assembler 的 snapshot：即使仍在缓冲，
            // "已经开始了工具调用"的事实也要进空补全判定，否则只有增量没有
            // 定稿的正常工具流会被误判为零输出而重试。
            observe(event, outcome);
            if (outcome.committed) {
              yield event;
            } else {
              pendingPrelude.push(event);
            }
            break;
          case "toolCall.input":
            if (!outcome.committed) {
              outcome.committed = true;
              for (const prelude of pendingPrelude.splice(0)) {
                yield prelude;
              }
            }
            observe(event, outcome);
            yield event;
            break;
          case "usage":
          case "finish":
            observe(event, outcome);
            // 已提交：照常下发。未提交：持有，等 EOF 判定后放行或随重试丢弃
            // ——否则空补全重试时上一次尝试的 finish/usage 会泄漏到 UI。
            if (outcome.committed) {
              yield event;
            } else {
              pendingTail.push(event);
            }
            break;
        }
      }

      // 自然 EOF：未提交时统一判定空补全。
      if (
        !outcome.committed &&
        isZeroOutputModelCompletion(outcome) &&
        emptyCompletionRetryCount < EMPTY_COMPLETION_MAX_RETRIES &&
        attempt < retry.maxAttempts &&
        !signal?.aborted
      ) {
        emptyCompletionRetryCount += 1;
        // 空补全重试的等待：无 provider Retry-After，按本地退避（ZCode
        // scheduleEmptyCompletionRetry 用 calculateRetryDelay(retry, attempt)）。
        await sleep(calculateRetryDelay(retry, attempt), signal);
        continue;
      }

      for (const event of [
        ...pendingPrelude.splice(0),
        ...pendingTail.splice(0),
      ]) {
        yield event;
      }
      return;
    } catch (error) {
      const failure = classifyModelFailure(error, signal);
      if (
        !outcome.committed &&
        isRetryableFailure(failure) &&
        attempt < retry.maxAttempts &&
        !signal?.aborted
      ) {
        await sleep(
          calculateRetryDelay(retry, attempt, failure.retryAfterMs),
          signal,
        );
        continue;
      }
      throw new ModelRequestError(error, failure);
    }
  }
}

function observe(
  event: StreamEvent,
  outcome: {
    textChars: number;
    reasoningChars: number;
    toolCallCount: number;
    usage:
      | { inputTokens: number | null; outputTokens: number | null }
      | undefined;
    finishReason: string | undefined;
  },
): void {
  switch (event.type) {
    case "text.delta":
      outcome.textChars += event.text.length;
      break;
    case "reasoning.delta":
      outcome.reasoningChars += event.text.length;
      break;
    case "toolCall.start":
      outcome.toolCallCount += 1;
      break;
    case "toolCall.input":
      // 定稿不重复计数：一次调用 = 一次 start。
      break;
    case "usage":
      outcome.usage = {
        inputTokens: event.inputTokens,
        outputTokens: event.outputTokens,
      };
      break;
    case "finish":
      outcome.finishReason = event.reason;
      break;
  }
}

/**
 * ZCode `isZeroOutputModelCompletion`：终止原因明确（上下文超限/拒绝/内容过滤）
 * 时不重试；finish 为 stop/tool-calls 的"合法空"也不重试；其余零输出且
 * 零 usage 的完成视为可疑，重试一次。
 */
function isZeroOutputModelCompletion(outcome: {
  textChars: number;
  reasoningChars: number;
  toolCallCount: number;
  usage:
    | { inputTokens: number | null; outputTokens: number | null }
    | undefined;
  finishReason: string | undefined;
}): boolean {
  const reason = outcome.finishReason;
  if (reason === undefined) return false;
  const normalized = reason.trim().toLowerCase();
  if (EMPTY_COMPLETION_RETRY_EXCLUSIONS.has(normalized)) return false;
  const nonStop = normalized !== "stop" && normalized !== "tooluse";
  const zeroUsage =
    outcome.usage === undefined ||
    ((outcome.usage.inputTokens ?? 0) === 0 &&
      (outcome.usage.outputTokens ?? 0) === 0);
  return (
    outcome.textChars === 0 &&
    outcome.reasoningChars === 0 &&
    outcome.toolCallCount === 0 &&
    nonStop &&
    zeroUsage
  );
}
