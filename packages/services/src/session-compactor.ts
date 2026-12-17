import {
  MICROCOMPACT_CLEARED_TOOL_RESULT_MESSAGE,
  buildDefaultMicrocompactThreshold,
  type ChatMessage,
  type MicrocompactPayload,
  type MicrocompactPolicyConfig,
  type ModelProvider,
} from "@vela/agent-core";
import { classifyContextComposition, type RunTurnInput } from "@vela/agent-core";
import { nowMs } from "@vela/shared";
import { SessionStateStore } from "./session-state.js";
import { classifyModelError } from "./model-error-classify.js";
import type { SessionRuntimeDeps } from "./session-runtime-deps.js";
import type { ConversationRowOf, ModelSelection } from "@vela/shared";
import type { SessionRepository } from "./session-repository.js";
import type { SessionFramePublisher } from "./session-frame-publisher.js";
import type { AttachmentContentReader } from "./attachment-store.js";
import { createServiceLogger } from "./service-logger.js";
import { hydrateChatHistory, isAbort, type HydratedChatHistory } from "./session-turn-input.js";
import {
  COMPACT_DEFAULTS,
  buildCompactPrompt,
  buildCompactSummaryMessage,
  estimateMessageTokens,
  extractCompactSummary,
  resolveCompactThreshold,
  resolveOutputReserve,
  shouldCompact,
} from "./session-compaction.js";

/**
 * 自动上下文压缩（ZCode Auto Compact 的 Vela 子集，从 SessionRuntime 拆出）。
 *
 * 按模型步骤检查。上下文从已提交的 provider 用量加上新增消息计算，
 * 失败只写进度，不替换历史。当前输入和完整工具批次都在保留边界之后。
 *
 * 同时是轮内 microcompact 的策略所有者（ZCode `resolveLocalMicrocompactConfig`
 * 的宿主化）：阈值从同一个 autoCompact 阈值推导，保持 microcompact 先于
 * Auto Compact 触发（microcompact 阈值恒低于压缩阈值）。
 */
export class SessionCompactor {
  /** 最近一次请求的上下文由 SessionStateStore 持有。 */
  /** 连续压缩失败次数（ZCode circuit breaker）。 */
  private readonly failures = new Map<string, number>();
  /** 每会话上一轮 assistant 完成时间（microcompact 空闲触发基准）。 */
  private readonly lastAssistantCompletedAt = new Map<string, number>();
  /** 统一 logger（AGENTS.md「日志」节）。 */
  private readonly logger = createServiceLogger("vela-compactor");

  constructor(
    private readonly sessions: SessionRepository,
    private readonly frames: SessionFramePublisher,
    private readonly createProvider: (input: {
      providerId: string;
      modelId: string;
      baseUrl: string | null;
      apiKey: string | null;
      kind: string;
      reasoningLevel?: string;
    }) => ModelProvider,
    private readonly attachmentReader?: AttachmentContentReader,
    private readonly resolveContextWindow?: (
      model: ModelSelection,
    ) => number | null,
    /** 模型允许的最大输出 token（ZCode optionSpecs.maxOutputTokens.max）。 */
    private readonly resolveMaxOutputTokens?: (
      model: ModelSelection,
    ) => number | null,
    private readonly microcompactPolicy?: MicrocompactPolicyConfig,
    private readonly state = new SessionStateStore(),
    private readonly modelLimits?: SessionRuntimeDeps["resolveModelLimits"],
  ) {}

  limits(model: ModelSelection) {
    const resolved = this.modelLimits?.(model);
    const window = resolved?.contextWindow ?? this.resolveContextWindow?.(model);
    const maxTokens = window ?? COMPACT_DEFAULTS.contextWindow;
    const output = resolved?.maxOutputTokens ?? this.resolveMaxOutputTokens?.(model) ?? undefined;
    return {
      maxTokens, output,
      windowSource: resolved?.windowSource ?? (window ? "manual" as const : "estimate" as const),
      autoCompactThresholdTokens: resolveCompactThreshold(maxTokens, output),
    };
  }

  /** 首次订阅和未订阅的后台任务共用持久水位。只首读，不扫描整段消息。 */
  usageFor(sessionId: string, refresh = false) {
    const current = this.state.usageFor(sessionId);
    if (current.contextWindow && !refresh) return current;
    const selection = this.sessions.findById(sessionId)?.model;
    if (!selection) return this.state.setContext(sessionId, null);
    const previous = current.contextWindow ?? this.sessions.readContextBaseline(sessionId);
    if (!previous) return current;
    const { output: _output, ...limits } = this.limits(selection);
    return this.state.setContext(sessionId, { ...previous, ...limits });
  }

  private publish(sessionId: string, model: ModelSelection, usedTokens: number, estimated: boolean,
    breakdown?: import("@vela/shared").ContextUsageBreakdownItem[], compacting = false) {
    const { output: _output, ...limits } = this.limits(model);
    const usage = this.state.setContext(sessionId, { ...limits, usedTokens, estimated, breakdown, compacting });
    this.frames.broadcastState(sessionId, { usage });
  }

  /** turn 收尾即记一次"完成"（空闲触发的基准；任何终态都刷新）。 */
  recordTurnCompleted(sessionId: string): void {
    this.lastAssistantCompletedAt.set(sessionId, nowMs());
  }

  /**
   * 轮内 microcompact 的 runTurn 输入段（ZCode `resolveLocalMicrocompactConfig`
   * 同职责）：enabled 必须显式 true（默认关闭），thresholdTokens 缺省时按
   * 当前模型上下文窗口推导 `buildDefaultMicrocompactThreshold(autoCompact)`。
   */
  microcompactTurnInput(
    model: ModelSelection,
    sessionId: string,
  ): {
    microcompact?: MicrocompactPolicyConfig;
    lastAssistantCompletedAtMs?: number;
  } {
    if (!this.microcompactPolicy || this.microcompactPolicy.enabled !== true)
      return {};
    const thresholdTokens = this.microcompactPolicy.thresholdTokens ??
      buildDefaultMicrocompactThreshold(this.limits(model).autoCompactThresholdTokens);
    return {
      microcompact: { ...this.microcompactPolicy, thresholdTokens },
      lastAssistantCompletedAtMs: this.lastAssistantCompletedAt.get(sessionId),
    };
  }

  /**
   * microcompact 边界落地（ZCode `messageHistory.replaceMessages` +
   * `MicrocompactBoundary` 事件的宿主化）：把被清理的工具结果行改写为占位符
   * 并广播 `row.upserted`，下一轮历史水合不再携带原始内容——否则每轮都会
   * 重复清理同样的内容，token 节省只在单轮内成立。
   *
   * 只改写成功结果的 `output.text`；失败/取消行的内容在 `error` 字段且默认
   * 受 clearErrorResults 保护，这里不动（ZCode 同样只清结果内容）。
   */
  persistMicrocompact(sessionId: string, payload: MicrocompactPayload): void {
    const cleared = new Set(payload.clearedToolCallIds);
    if (cleared.size === 0) return;
    for (const row of this.sessions.readRows(sessionId)) {
      if (row.kind !== "toolCall" || !cleared.has(row.toolCallId)) continue;
      if (row.output === undefined) continue;
      const next = {
        ...row,
        output: { text: MICROCOMPACT_CLEARED_TOOL_RESULT_MESSAGE },
      };
      this.frames.updateRow(sessionId, next, { op: "row.upserted", row: next });
    }
    this.logger.info("microcompact applied", {
      sessionId,
      clearedMessageCount: payload.clearedMessageCount,
      trigger: payload.trigger,
      tokensSaved: payload.tokensSaved,
    });
  }

  forget(sessionId: string): void {
    this.failures.delete(sessionId);
    this.lastAssistantCompletedAt.delete(sessionId);
  }

  clear(): void {
    this.failures.clear();
    this.lastAssistantCompletedAt.clear();
  }

  /** 一个执行轮只摘要一次相同前缀。工具结果追加在已提交的 assistant 水位之后。 */
  stepContext(input: {
    sessionId: string; provider: ModelProvider; model: ModelSelection;
    history: HydratedChatHistory; systemPrompt: string; signal: AbortSignal;
  }): NonNullable<RunTurnInput["context"]> {
    const { sessionId, model, history, systemPrompt } = input;
    const limits = this.limits(model);
    const previous = this.usageFor(sessionId).contextWindow;
    let baseline = previous?.estimated ? undefined : previous?.usedTokens;
    let covered = history.messages.length;
    let prefix = history.retainedTurn;
    let sources = history.messageSources;
    let requestCount = 0;
    let requestLength = 0;
    let breakdown: ReturnType<typeof classifyContextComposition>;
    return {
      historyChanged: () => { baseline = undefined; },
      prepare: async (messages, tools, retry) => {
        if (retry && (!prefix || classifyModelError(retry.error).code !== "fault.contextExceeded")) return null;
        const overhead = Math.ceil((systemPrompt.length + JSON.stringify(tools).length) / COMPACT_DEFAULTS.charsPerToken);
        requestCount = baseline === undefined ? overhead + estimateMessageTokens(messages)
          : baseline + estimateMessageTokens(messages.slice(covered));
        let replacement: ChatMessage[] | undefined;
        if (prefix && (retry || requestCount >= limits.autoCompactThresholdTokens)) {
          const reduced = await this.compactIfNeeded({ ...input, tokenCount: requestCount,
            history: { messages: [...messages], messageSources: sources, retainedTurn: prefix },
            force: !!retry, origin: "auto", overhead });
          if (reduced) {
            sources = ["compact_summary", ...sources.slice(prefix.messageIndex)];
            prefix = undefined;
            replacement = reduced;
            requestCount = overhead + estimateMessageTokens(reduced);
          }
        }
        if (retry && !replacement) return null;
        const current = replacement ?? messages;
        requestLength = current.length;
        breakdown = classifyContextComposition({ messages: current, messageSources: sources, systemPrompt, tools });
        this.publish(sessionId, model, requestCount, true, breakdown);
        const remaining = Math.max(1, limits.maxTokens - requestCount);
        return { replacement, maxTokens: limits.output ? Math.min(limits.output, remaining) : undefined };
      },
      committed: (messages, usage) => {
        const inputTokens = usage?.inputTokens ?? requestCount;
        const outputTokens = usage?.outputTokens ?? estimateMessageTokens(messages.slice(requestLength));
        baseline = inputTokens + outputTokens;
        covered = messages.length;
        this.publish(sessionId, model, baseline, usage?.inputTokens == null || usage.outputTokens == null, breakdown);
      },
    };
  }

  /** 手动 `/compact`：跳过阈值判断。调用方负责确认会话空闲。 */
  async compactNow(input: {
    sessionId: string;
    model: ModelSelection;
    signal: AbortSignal;
    providerConfig: {
      baseUrl: string | null;
      apiKey: string | null;
      kind: string;
    };
    /** `/compact [instructions]` 的可选说明；缺席时与旧手动压缩同行为。 */
    instructions?: string;
  }): Promise<{ compacted: boolean }> {
    const provider = this.createProvider({
      providerId: input.model.providerId,
      modelId: input.model.modelId,
      baseUrl: input.providerConfig.baseUrl,
      apiKey: input.providerConfig.apiKey,
      kind: input.providerConfig.kind,
      reasoningLevel: input.model.options?.reasoningLevel,
    });
    const history = await hydrateChatHistory(
      this.sessions.readRows(input.sessionId),
      this.attachmentReader,
    );
    if (input.signal.aborted) return { compacted: false };
    const result = await this.compactIfNeeded({
      sessionId: input.sessionId,
      provider,
      model: input.model,
      history,
      signal: input.signal,
      force: true,
      origin: "manual",
      ...(input.instructions ? { instructions: input.instructions } : {}),
    });
    return { compacted: result !== null };
  }

  async compactIfNeeded(input: {
    sessionId: string;
    provider: ModelProvider;
    model: ModelSelection;
    history: HydratedChatHistory;
    signal: AbortSignal;
    /** 手动 /compact：跳过阈值判断，只要存在可摘要的历史就执行。 */
    force?: boolean;
    tokenCount?: number;
    overhead?: number;
    origin?: "auto" | "manual";
    /** `/compact [instructions]` 的可选说明，进入摘要提示尾部。 */
    instructions?: string;
  }): Promise<ChatMessage[] | null> {
    const { sessionId, provider, model, history, signal } = input;
    signal.throwIfAborted();
    const retained = history.retainedTurn;
    if (!retained) return null;
    const limits = this.limits(model);
    const previous = this.usageFor(sessionId).contextWindow;
    const consecutiveFailures = this.failures.get(sessionId) ?? 0;
    if (input.origin !== "manual" && consecutiveFailures >= COMPACT_DEFAULTS.maxConsecutiveFailures) return null;
    const decision = shouldCompact({
      messages: history.messages,
      lastInputTokens: input.tokenCount ?? previous?.usedTokens ?? null,
      contextWindow: limits.maxTokens,
      maxOutputTokens: limits.output,
      consecutiveFailures,
    });
    if (!input.force && !decision.compact) return null;

    const marker = this.frames.appendRow(sessionId, retained.turnId, {
      kind: "timelineMarker",
      lane: "assistantWork",
      marker: {
        type: "compact",
        origin: input.origin ?? "auto",
        status: "running",
        tokensBefore: decision.tokenCount,
      },
    }) as ConversationRowOf<"timelineMarker">;
    this.publish(sessionId, model, decision.tokenCount, input.tokenCount !== undefined || (previous?.estimated ?? true), previous?.breakdown, true);
    const busyWindow = this.state.usageFor(sessionId).contextWindow;

    try {
      // 保留最近一轮由 `HydratedChatHistory.retainedTurn` 决定（ZCode auto 模式
      // 同样只保留最近 1 个 assistant-started round；水合层已有分叉/边界处理，
      // 不再用 splitHistoryForCompact 按最后一条 user 猜边界）。
      const summarized = history.messages.slice(0, retained.messageIndex);
      const preserved = history.messages.slice(retained.messageIndex);
      // 修复依据：ZCode `capCompactSummaryMaxOutputTokens` 把摘要上限直接取
      // Auto Compact 的输出预留。旧的固定 8K 常量（COMPACT_DEFAULTS.summaryMaxTokens）
      // 在大窗口会话上会让摘要被 length 截断，拿不到 </summary> → 连续 3 次
      // compact.summary-missing 后熔断。预留就是触发压缩时正好空出来的窗口，
      // 用它作摘要上限既足够又不会挤掉保留段。
      const summaryMaxTokens = resolveOutputReserve(limits.maxTokens, limits.output);
      let text = "";
      for await (const event of provider.streamChat({
        systemPrompt: "You compress coding-agent conversation history.",
        messages: [
          ...summarized,
          { role: "user", content: buildCompactPrompt(input.instructions) },
        ],
        tools: [],
        signal,
        maxTokens: summaryMaxTokens,
      })) {
        if (event.type === "text.delta") text += event.text;
      }
      signal.throwIfAborted();
      const summary = extractCompactSummary(text);
      if (summary === null) throw new Error("compact.summary-missing");

      const nextHistory = [buildCompactSummaryMessage(summary), ...preserved];
      const tokensAfter = estimateMessageTokens(nextHistory) + (input.overhead ?? 0);
      const next = {
        ...marker,
        marker: {
          ...marker.marker,
          status: "success" as const,
          tokensAfter,
          summary,
          preservedFromRowId: retained.rowId,
        },
      };
      this.frames.updateRow(sessionId, next, { op: "row.upserted", row: next });
      this.failures.delete(sessionId);
      this.publish(sessionId, model, tokensAfter, true);
      return nextHistory;
    } catch (error) {
      const cancelled = signal.aborted || isAbort(error);
      const next = {
        ...marker,
        marker: {
          ...marker.marker,
          status: cancelled ? ("cancelled" as const) : ("failed" as const),
        },
      };
      this.frames.updateRow(sessionId, next, { op: "row.upserted", row: next });
      // 手动压缩被新输入中断后，迟到的失败回执不能恢复旧水位。
      if (this.state.usageFor(sessionId).contextWindow === busyWindow) {
        const usage = this.state.setContext(sessionId, previous);
        this.frames.broadcastState(sessionId, { usage });
      }
      if (cancelled) {
        if (input.origin === "manual") return null;
        signal.throwIfAborted();
        throw error;
      }
      // 连续失败达到上限后交给 shouldCompact 短路，不再每轮都额外请求一次。
      this.failures.set(sessionId, (this.failures.get(sessionId) ?? 0) + 1);
      return null;
    }
  }
}
