import {
  buildDefaultMicrocompactThreshold,
  type ChatMessage,
  type MicrocompactPolicyConfig,
  type ModelProvider,
} from "@vela/agent-core";
import { nowMs } from "@vela/shared";
import type { ConversationRowOf, ModelSelection } from "@vela/shared";
import type { SessionRepository } from "./session-repository.js";
import type { SessionFramePublisher } from "./session-frame-publisher.js";
import type { AttachmentContentReader } from "./attachment-store.js";
import { isAbort, toChatHistory } from "./session-turn-input.js";
import {
  buildCompactPrompt,
  buildCompactSummaryMessage,
  estimateMessageTokens,
  extractCompactSummary,
  resolveCompactThreshold,
  shouldCompact,
  splitHistoryForCompact,
} from "./session-compaction.js";

/**
 * 自动上下文压缩（ZCode Auto Compact 的 Vela 子集，从 SessionRuntime 拆出）。
 *
 * 时机：下一轮发送前。上一轮 provider 回报的 inputTokens 是最准的上下文基线；
 * 没有基线时按 3 字符 ≈ 1 token 估算。压缩成功后返回替换后的历史
 * （summary + 最近一轮），失败返回 null 继续用原历史——压缩是优化，
 * 不应让这一轮发不出去。
 *
 * 同时是轮内 microcompact 的策略所有者（ZCode `resolveLocalMicrocompactConfig`
 * 的宿主化）：阈值从同一个 autoCompact 阈值推导，保持 microcompact 先于
 * Auto Compact 触发（microcompact 阈值恒低于压缩阈值）。
 */
export class SessionCompactor {
  /** 每会话最近一次模型请求的 inputTokens。 */
  private readonly lastInputTokens = new Map<string, number>();
  /** 连续压缩失败次数（ZCode circuit breaker）。 */
  private readonly failures = new Map<string, number>();
  /** 每会话上一轮 assistant 完成时间（microcompact 空闲触发基准）。 */
  private readonly lastAssistantCompletedAt = new Map<string, number>();

  constructor(
    private readonly sessions: SessionRepository,
    private readonly frames: SessionFramePublisher,
    private readonly createProvider: (input: {
      providerId: string;
      modelId: string;
      baseUrl: string | null;
      apiKey: string | null;
      kind: string;
    }) => ModelProvider,
    private readonly attachmentReader?: AttachmentContentReader,
    private readonly resolveContextWindow?: (
      model: ModelSelection,
    ) => number | null,
    private readonly microcompactPolicy?: MicrocompactPolicyConfig,
  ) {}

  recordLatestInputTokens(sessionId: string, tokens: number | null): void {
    if (tokens !== null) this.lastInputTokens.set(sessionId, tokens);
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
    const contextWindow = this.resolveContextWindow?.(model) ?? null;
    const thresholdTokens =
      this.microcompactPolicy.thresholdTokens ??
      buildDefaultMicrocompactThreshold(
        resolveCompactThreshold(contextWindow ?? undefined),
      );
    return {
      microcompact: { ...this.microcompactPolicy, thresholdTokens },
      lastAssistantCompletedAtMs: this.lastAssistantCompletedAt.get(sessionId),
    };
  }

  forget(sessionId: string): void {
    this.lastInputTokens.delete(sessionId);
    this.failures.delete(sessionId);
    this.lastAssistantCompletedAt.delete(sessionId);
  }

  clear(): void {
    this.lastInputTokens.clear();
    this.failures.clear();
    this.lastAssistantCompletedAt.clear();
  }

  /** 手动 `/compact`：跳过阈值判断。调用方负责确认会话空闲。 */
  async compactNow(input: {
    sessionId: string;
    model: ModelSelection;
    providerConfig: {
      baseUrl: string | null;
      apiKey: string | null;
      kind: string;
    };
  }): Promise<{ compacted: boolean }> {
    const provider = this.createProvider({
      providerId: input.model.providerId,
      modelId: input.model.modelId,
      baseUrl: input.providerConfig.baseUrl,
      apiKey: input.providerConfig.apiKey,
      kind: input.providerConfig.kind,
    });
    const history = await toChatHistory(
      this.sessions.readRows(input.sessionId),
      this.attachmentReader,
    );
    const result = await this.compactIfNeeded({
      sessionId: input.sessionId,
      turnId: "",
      provider,
      model: input.model,
      history,
      signal: new AbortController().signal,
      force: true,
      origin: "manual",
    });
    return { compacted: result !== null };
  }

  async compactIfNeeded(input: {
    sessionId: string;
    turnId: string;
    provider: ModelProvider;
    model: ModelSelection;
    history: ChatMessage[];
    signal: AbortSignal;
    /** 手动 /compact：跳过阈值判断，只要存在可摘要的历史就执行。 */
    force?: boolean;
    origin?: "auto" | "manual";
  }): Promise<ChatMessage[] | null> {
    const { sessionId, turnId, provider, model, history, signal } = input;
    const decision = shouldCompact({
      messages: history,
      lastInputTokens: this.lastInputTokens.get(sessionId) ?? null,
      contextWindow: this.resolveContextWindow?.(model) ?? null,
      consecutiveFailures: this.failures.get(sessionId) ?? 0,
    });
    if (input.force === true) {
      const userCount = history.filter(
        (message) => message.role === "user",
      ).length;
      if (userCount < 1) return null;
    } else if (!decision.compact) {
      return null;
    }

    // marker 属于上一轮（压缩发生在上一轮末尾与下一轮输入之间）。
    const previousTurnId = this.sessions
      .readRows(sessionId)
      .filter((row) => row.turnId !== turnId)
      .at(-1)?.turnId;
    if (!previousTurnId) return null;

    const marker = this.frames.appendRow(sessionId, previousTurnId, {
      kind: "timelineMarker",
      lane: "assistantWork",
      marker: {
        type: "compact",
        origin: input.origin ?? "auto",
        status: "running",
        tokensBefore: decision.tokenCount,
      },
    }) as ConversationRowOf<"timelineMarker">;

    try {
      const { summarized, preserved } = splitHistoryForCompact(history);
      let text = "";
      for await (const event of provider.streamChat({
        systemPrompt: "You compress coding-agent conversation history.",
        messages: [
          ...summarized,
          { role: "user", content: buildCompactPrompt() },
        ],
        tools: [],
        signal,
      })) {
        if (event.type === "text.delta") text += event.text;
      }
      const summary = extractCompactSummary(text);
      if (summary === null) throw new Error("compact.summary-missing");

      const nextHistory = [buildCompactSummaryMessage(summary), ...preserved];
      const tokensAfter = estimateMessageTokens(nextHistory);
      const next = {
        ...marker,
        marker: {
          ...marker.marker,
          status: "success" as const,
          tokensAfter,
          summary,
        },
      };
      this.frames.updateRow(sessionId, next, { op: "row.upserted", row: next });
      this.failures.delete(sessionId);
      this.lastInputTokens.set(sessionId, tokensAfter);
      return nextHistory;
    } catch (error) {
      const cancelled = isAbort(error);
      const next = {
        ...marker,
        marker: {
          ...marker.marker,
          status: cancelled ? ("cancelled" as const) : ("failed" as const),
        },
      };
      this.frames.updateRow(sessionId, next, { op: "row.upserted", row: next });
      if (cancelled) throw error;
      // 连续失败达到上限后交给 shouldCompact 短路，不再每轮都额外请求一次。
      this.failures.set(sessionId, (this.failures.get(sessionId) ?? 0) + 1);
      return null;
    }
  }
}
