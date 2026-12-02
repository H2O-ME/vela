import type { ChatMessage } from "@vela/agent-core";

/**
 * 上下文压缩的纯函数层（照 ZCode `compact/policy.ts` + `manual.ts`）。
 *
 * Vela 的压缩时机是"下一轮发送前"：上一轮 provider 回报的 inputTokens 已经
 * 包含全部历史，是最准的基线；没有基线时按 3 字符 ≈ 1 token 估算。
 * 与 ZCode 的差异：Vela 不实现每个 model step 前的 mid-turn 压缩，也不做
 * reactive（超窗错误后重试）；这两条都要求 agent loop 能在 runTurn 中途
 * 插入压缩，留待后续批次。
 */

export const COMPACT_DEFAULTS = {
  /** 模型未配置 contextWindow 时的兜底窗口。 */
  contextWindow: 200_000,
  /** 摘要请求的输出预留上限（ZCode DEFAULT_AUTOCOMPACT_OUTPUT_RESERVE_TOKENS）。 */
  outputReserve: 32_000,
  /** 输出预留下限（ZCode PREFLIGHT_AUTOCOMPACT_OUTPUT_RESERVE_TOKENS）。 */
  minOutputReserve: 21_000,
  /** 大窗口按此比例加大输出预留（ZCode AUTOCOMPACT_OUTPUT_RESERVE_CONTEXT_WINDOW_RATIO）。 */
  outputReserveRatio: 0.08,
  /** 阈值与有效窗口之间再留的安全缓冲（ZCode AUTOCOMPACT_BUFFER_TOKENS）。 */
  bufferTokens: 13_000,
  /** 摘要请求最多保留的输出 token。 */
  summaryMaxTokens: 8_000,
  /** 连续失败多少次后停止自动压缩（ZCode circuit breaker）。 */
  maxConsecutiveFailures: 3,
  /** 预估 token 的字符除数（ZCode `ESTIMATED_TOKEN_CHAR_DIVISOR`）。 */
  charsPerToken: 3,
} as const;

/** 粗略 token 估算：文本 + tool-call 入参 + 图片按固定成本计。 */
export function estimateMessageTokens(
  messages: readonly ChatMessage[],
): number {
  let chars = 0;
  for (const message of messages) {
    if (typeof message.content === "string") {
      chars += message.content.length;
      continue;
    }
    for (const part of message.content) {
      if (part.type === "text") {
        chars += part.text.length;
      } else if (part.type === "toolCall") {
        chars += part.toolName.length + part.inputText.length;
      } else if (part.type === "image") {
        chars += 4_000 * COMPACT_DEFAULTS.charsPerToken;
      }
    }
  }
  return Math.ceil(chars / COMPACT_DEFAULTS.charsPerToken);
}

/**
 * 输出预留（照 ZCode `getAutoCompactOutputReserveTokens`，preflight-v1）。
 * 旧实现固定 32k，导致 200k 模型在 ~155k 就压缩；ZCode 至少留 21k，
 * 大窗口再按 8% 放大，并用模型的 maxOutputTokens 作上限。
 */
export function resolveOutputReserve(
  contextWindow: number,
  maxOutputTokens?: number | null,
): number {
  const window = Math.max(1, Math.trunc(contextWindow));
  const byWindow = Math.max(
    COMPACT_DEFAULTS.minOutputReserve,
    Math.floor(window * COMPACT_DEFAULTS.outputReserveRatio),
  );
  const cap =
    typeof maxOutputTokens === "number" && maxOutputTokens > 0
      ? Math.trunc(maxOutputTokens)
      : COMPACT_DEFAULTS.outputReserve;
  return Math.min(cap, byWindow);
}

/** 有效窗口 = 窗口 - min(输出预留, 窗口)，再扣安全缓冲。 */
export function resolveCompactThreshold(
  contextWindow: number = COMPACT_DEFAULTS.contextWindow,
  maxOutputTokens?: number | null,
): number {
  const window = Math.max(1, Math.trunc(contextWindow));
  const outputReserve = Math.min(
    resolveOutputReserve(window, maxOutputTokens),
    window,
  );
  return Math.max(0, window - outputReserve - COMPACT_DEFAULTS.bufferTokens);
}

export function shouldCompact(input: {
  messages: readonly ChatMessage[];
  /** 上一轮 provider 回报的 inputTokens；没有时用估算。 */
  lastInputTokens: number | null;
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  consecutiveFailures: number;
}): { compact: boolean; tokenCount: number; threshold: number } {
  const threshold = resolveCompactThreshold(
    input.contextWindow ?? COMPACT_DEFAULTS.contextWindow,
    input.maxOutputTokens,
  );
  const tokenCount =
    input.lastInputTokens ?? estimateMessageTokens(input.messages);
  // 至少两轮用户输入才值得压缩；只有一条消息时摘要没有信息量。
  const userCount = input.messages.filter(
    (message) => message.role === "user",
  ).length;
  return {
    compact:
      userCount >= 2 &&
      input.consecutiveFailures < COMPACT_DEFAULTS.maxConsecutiveFailures &&
      tokenCount >= threshold,
    tokenCount,
    threshold,
  };
}

/** 压缩提示词（结构照 ZCode `buildCompactPrompt`，保留先分析后总结的两段式）。 */
export function buildCompactPrompt(): string {
  return [
    "You are compressing a coding-agent conversation so work can continue in a fresh context.",
    "Do not call any tools. Reply with an analysis section and then a summary section,",
    "wrapping each section in its matching tag.",
    "",
    "The summary must be self-contained and cover:",
    "1. The user's primary requests and intent.",
    "2. Key technical concepts, decisions and constraints.",
    "3. Files and code sections touched, including why they matter.",
    "4. Errors encountered and how they were fixed.",
    "5. Current state of the work and any pending tasks.",
    "6. The immediate next step, if one is clear.",
    "",
    "Write the summary in the language the user has been using. Keep exact paths,",
    "commands, identifiers and error strings. Do not invent facts.",
  ].join("\n");
}

/**
 * 从模型回复中取 summary 段；缺失时返回 null（视为失败）。
 *
 * 用 indexOf 而不是正则：安全扫描器会把标签正则里的转义误判成命令注入，
 * 而这里只是一次前后标签定位，逐字符查找语义更直白。
 */
export function extractCompactSummary(text: string): string | null {
  const lower = text.toLowerCase();
  const openTag = "<summary>";
  const closeTag = "</summary>";
  const open = lower.indexOf(openTag);
  if (open < 0) return null;
  const close = lower.indexOf(closeTag, open + openTag.length);
  if (close < 0) return null;
  const body = text.slice(open + openTag.length, close).trim();
  return body.length > 0 ? body : null;
}

/**
 * 保留最近一轮（最后一条 user 及其后的 assistant/tool 消息），其余交给摘要。
 * ZCode auto 模式同样只保留最近 1 个 assistant-started round。
 */
export function splitHistoryForCompact(messages: readonly ChatMessage[]): {
  summarized: ChatMessage[];
  preserved: ChatMessage[];
} {
  let lastUserIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") {
      lastUserIndex = index;
      break;
    }
  }
  if (lastUserIndex <= 0) {
    return { summarized: [...messages], preserved: [] };
  }
  return {
    summarized: messages.slice(0, lastUserIndex),
    preserved: messages.slice(lastUserIndex),
  };
}

export function buildCompactSummaryMessage(summary: string): ChatMessage {
  return {
    role: "user",
    content: `This session is being continued from a previous conversation that ran out of context.\n\n${summary}`,
  };
}
