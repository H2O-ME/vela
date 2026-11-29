import type { ChatMessage } from "./provider.js";

/**
 * 轮内 microcompact（照 ZCode `core/src/compact/microcompact.ts` 的
 * LocalToolResultClear 策略）：token 压力触发时，把较早的、可压缩工具的
 * 结果文本整体替换为占位符，只保留最近 N 组。
 *
 * 纯函数：不动输入数组（返回新数组），不做 IO，也不持久化。
 * ZCode 会在 runtime 里把清理结果写回 messageHistory 并发 MicrocompactBoundary
 * 事件；Vela 目前只在 runTurn 的内存消息上生效（跨轮持久化待后续批次），
 * payload 由调用方上报（events.onMicrocompact），为持久化留契约。
 *
 * 与 ZCode 的清单差异：可压缩工具为 Vela 实际存在的
 * Read/Bash/Grep/Glob/WebFetch/Edit/Write（ZCode 另有 ApplyPatch/WebSearch）。
 */

export const MICROCOMPACT_CLEARED_TOOL_RESULT_MESSAGE =
  "[Old tool result content cleared]";
export const DEFAULT_MICROCOMPACT_KEEP_RECENT_TOOL_RESULTS = 5;
export const DEFAULT_MICROCOMPACT_IDLE_THRESHOLD_MINUTES = 60;
export const DEFAULT_MICROCOMPACT_MIN_TOKEN_SAVINGS = 256;
export const DEFAULT_MICROCOMPACT_THRESHOLD_RATIO = 0.9;
export const DEFAULT_MICROCOMPACT_THRESHOLD_BUFFER_TOKENS = 2_000;
export const DEFAULT_MICROCOMPACT_COMPACTABLE_TOOLS = [
  "Read",
  "Bash",
  "Grep",
  "Glob",
  "WebFetch",
  "Edit",
  "Write",
] as const;

/** 预估 token 的字符除数（ZCode `ESTIMATED_TOKEN_CHAR_DIVISOR` 同值）。 */
const ESTIMATED_TOKEN_CHAR_DIVISOR = 3;

export interface MicrocompactPolicyConfig {
  enabled?: boolean;
  /** 估算 token 达到该阈值即触发（ZCode 默认 min(0.9×autoCompact, autoCompact−2000)）。 */
  thresholdTokens?: number;
  /** 距上一轮 assistant 完成超过该分钟数即触发（时间触发）。 */
  idleThresholdMinutes?: number;
  keepRecentToolResults?: number;
  compactableToolNames?: readonly string[];
  /** 失败的工具结果默认保护（模型可能还要读错误细节）；true 时一并清理。 */
  clearErrorResults?: boolean;
  minTokenSavings?: number;
}

export type MicrocompactTrigger = "time_based" | "token_pressure";

export type MicrocompactSkipReason =
  | "disabled"
  | "not_triggered"
  | "no_candidates"
  | "nothing_to_clear"
  | "below_min_savings";

export interface MicrocompactDecision {
  estimatedTokenCount: number;
  reason: MicrocompactSkipReason | "applied";
  thresholdTokens?: number;
  trigger?: MicrocompactTrigger;
}

export interface MicrocompactPayload {
  clearedMessageCount: number;
  clearedToolCallIds: string[];
  keptToolCallIds: string[];
  postMicrocompactTokenCount: number;
  preMicrocompactTokenCount: number;
  tokensSaved: number;
  trigger: MicrocompactTrigger;
}

export interface MicrocompactResult {
  decision: MicrocompactDecision;
  messages: ChatMessage[];
  payload?: MicrocompactPayload;
}

interface ToolResultCandidate {
  index: number;
  toolCallId: string;
}

/**
 * microcompact 阈值 = min(0.9 × autoCompact 阈值, autoCompact 阈值 − 2000)
 * （ZCode buildDefaultMicrocompactThreshold 逐字移植）。
 */
export function buildDefaultMicrocompactThreshold(
  autoCompactThreshold: number,
): number {
  const ratioThreshold = Math.floor(
    autoCompactThreshold * DEFAULT_MICROCOMPACT_THRESHOLD_RATIO,
  );
  const bufferThreshold =
    autoCompactThreshold - DEFAULT_MICROCOMPACT_THRESHOLD_BUFFER_TOKENS;
  return Math.max(0, Math.min(ratioThreshold, bufferThreshold));
}

/**
 * 粗略 token 估算（ZCode estimateMessageTokens 同形：**逐消息** ceil 后求和）。
 * assistant 的 tool-call 入参独立计数，图片按固定成本计入。
 */
export function estimateMessageTokens(
  messages: readonly ChatMessage[],
): number {
  let total = 0;
  for (const message of messages) {
    total += Math.ceil(
      messageCharCount(message) / ESTIMATED_TOKEN_CHAR_DIVISOR,
    );
  }
  return total;
}

function messageCharCount(message: ChatMessage): number {
  if (typeof message.content === "string") {
    return message.content.length;
  }
  let chars = 0;
  for (const part of message.content) {
    if (part.type === "text") {
      chars += part.text.length;
    } else if (part.type === "toolCall") {
      chars += part.toolName.length + part.inputText.length;
    } else if (part.type === "image") {
      chars += 4_000 * ESTIMATED_TOKEN_CHAR_DIVISOR;
    }
  }
  return chars;
}

export function maybeMicrocompact(input: {
  messages: readonly ChatMessage[];
  config?: MicrocompactPolicyConfig;
  lastAssistantCompletedAtMs?: number;
  nowMs?: number;
}): MicrocompactResult {
  const config = input.config ?? {};
  const messages = input.messages.map(cloneMessage);
  const estimatedTokenCount = estimateMessageTokens(messages);
  const thresholdTokens = positiveInt(config.thresholdTokens);

  if (config.enabled === false) {
    return {
      decision: { estimatedTokenCount, reason: "disabled", thresholdTokens },
      messages,
    };
  }

  const trigger = resolveMicrocompactTrigger({
    config,
    estimatedTokenCount,
    lastAssistantCompletedAtMs: input.lastAssistantCompletedAtMs,
    nowMs: input.nowMs,
    thresholdTokens,
  });
  if (!trigger) {
    return {
      decision: {
        estimatedTokenCount,
        reason: "not_triggered",
        thresholdTokens,
      },
      messages,
    };
  }

  const candidateGroups = collectCompactableToolResultGroups(messages, config);
  if (candidateGroups.length === 0) {
    return {
      decision: {
        estimatedTokenCount,
        reason: "no_candidates",
        thresholdTokens,
        trigger,
      },
      messages,
    };
  }

  const keepCount = Math.max(
    1,
    positiveInt(config.keepRecentToolResults) ??
      DEFAULT_MICROCOMPACT_KEEP_RECENT_TOOL_RESULTS,
  );
  const clearGroupCount = Math.max(0, candidateGroups.length - keepCount);
  if (clearGroupCount === 0) {
    return {
      decision: {
        estimatedTokenCount,
        reason: "nothing_to_clear",
        thresholdTokens,
        trigger,
      },
      messages,
    };
  }

  // 组按时间序排列；clearGroupCount 是"整组"粒度（ZCode 同：一组 = 一个
  // assistant 轮的工具结果），保留最近 keepCount 组。
  const toClear = candidateGroups.slice(0, clearGroupCount).flat();
  const toKeep = candidateGroups.slice(clearGroupCount).flat();
  for (const candidate of toClear) {
    const message = messages[candidate.index];
    if (!message) continue;
    messages[candidate.index] = {
      ...message,
      content: MICROCOMPACT_CLEARED_TOOL_RESULT_MESSAGE,
    };
  }

  const postTokenCount = estimateMessageTokens(messages);
  const tokensSaved = Math.max(0, estimatedTokenCount - postTokenCount);
  const minSavings =
    positiveInt(config.minTokenSavings) ??
    DEFAULT_MICROCOMPACT_MIN_TOKEN_SAVINGS;
  if (tokensSaved < minSavings) {
    // 省太少不值得改写历史：整体回退到原消息（ZCode 同判定）。
    return {
      decision: {
        estimatedTokenCount,
        reason: "below_min_savings",
        thresholdTokens,
        trigger,
      },
      messages: input.messages.map(cloneMessage),
    };
  }

  return {
    decision: {
      estimatedTokenCount,
      reason: "applied",
      thresholdTokens,
      trigger,
    },
    messages,
    payload: {
      clearedMessageCount: toClear.length,
      clearedToolCallIds: toClear.map((candidate) => candidate.toolCallId),
      keptToolCallIds: toKeep.map((candidate) => candidate.toolCallId),
      postMicrocompactTokenCount: postTokenCount,
      preMicrocompactTokenCount: estimatedTokenCount,
      tokensSaved,
      trigger,
    },
  };
}

function resolveMicrocompactTrigger(input: {
  config: MicrocompactPolicyConfig;
  estimatedTokenCount: number;
  lastAssistantCompletedAtMs?: number;
  nowMs?: number;
  thresholdTokens?: number;
}): MicrocompactTrigger | undefined {
  const idleThresholdMinutes =
    positiveInt(input.config.idleThresholdMinutes) ??
    DEFAULT_MICROCOMPACT_IDLE_THRESHOLD_MINUTES;
  if (
    input.lastAssistantCompletedAtMs !== undefined &&
    Number.isFinite(input.lastAssistantCompletedAtMs)
  ) {
    const elapsedMs =
      (input.nowMs ?? Date.now()) - input.lastAssistantCompletedAtMs;
    if (elapsedMs > idleThresholdMinutes * 60_000) {
      return "time_based";
    }
  }

  if (
    input.thresholdTokens !== undefined &&
    input.estimatedTokenCount >= input.thresholdTokens
  ) {
    return "token_pressure";
  }

  return undefined;
}

/**
 * 收集可清理的工具结果，按 assistant 轮分组。
 *
 * ZCode 的分组规则：assistant（带 toolCalls）开新组；其后连续的 tool 结果
 * 归入当前组。Vela 的 ChatMessage 同构：assistant 的 toolCall 在 content parts，
 * 结果是独立的 role=tool 消息（toolCallId/toolName 直接可用）。
 */
function collectCompactableToolResultGroups(
  messages: readonly ChatMessage[],
  config: MicrocompactPolicyConfig,
): ToolResultCandidate[][] {
  const compactableTools = new Set(
    config.compactableToolNames ?? DEFAULT_MICROCOMPACT_COMPACTABLE_TOOLS,
  );
  const clearErrorResults = config.clearErrorResults === true;
  const groups: ToolResultCandidate[][] = [];
  let currentGroup: ToolResultCandidate[] | undefined;

  const flushCurrentGroup = (): void => {
    if (currentGroup && currentGroup.length > 0) {
      groups.push(currentGroup);
    }
    currentGroup = undefined;
  };

  messages.forEach((message, index) => {
    if (message.role === "assistant") {
      const hasToolCalls =
        typeof message.content !== "string" &&
        message.content.some((part) => part.type === "toolCall");
      if (hasToolCalls) {
        flushCurrentGroup();
        currentGroup = [];
      }
      return;
    }

    if (message.role !== "tool") return;
    if (!message.toolCallId || !message.toolName) return;
    if (!compactableTools.has(message.toolName)) return;
    if (message.isError === true && !clearErrorResults) return;
    if (isClearedContent(message.content)) return;
    // 媒体结果受保护（ZCode hasMediaToolResultContent）：Vela 的工具结果是
    // 纯文本，这里按内容数组兜底检查。
    if (hasMediaContent(message.content)) return;

    if (!currentGroup) {
      groups.push([{ index, toolCallId: message.toolCallId }]);
      return;
    }
    currentGroup.push({ index, toolCallId: message.toolCallId });
  });

  flushCurrentGroup();
  return groups;
}

function isClearedContent(content: ChatMessage["content"]): boolean {
  return content === MICROCOMPACT_CLEARED_TOOL_RESULT_MESSAGE;
}

function hasMediaContent(content: ChatMessage["content"]): boolean {
  if (typeof content === "string") return false;
  return content.some((part) => part.type === "image");
}

function cloneMessage(message: ChatMessage): ChatMessage {
  if (typeof message.content === "string") {
    return { ...message };
  }
  return { ...message, content: message.content.map((part) => ({ ...part })) };
}

function positiveInt(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value) || value < 0)
    return undefined;
  return Math.floor(value);
}
