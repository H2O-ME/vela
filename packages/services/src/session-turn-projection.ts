import type {
  AssistantTextRow,
  ConversationRow,
  ConversationRowOf,
  DeltaOp,
  ReasoningRow,
  TimelineMarkerPayload,
  ToolCallError,
} from "@vela/shared";
import { nowMs } from "@vela/shared";
import {
  TOOL_CANCELLED_CODE,
  type AgentLoopEvents,
  type MicrocompactPayload,
} from "@vela/agent-core";

/**
 * 会话投影：把 Agent 事件翻译成会话行增量。
 *
 * 对齐 ZCode `bootstrap/src/zcode-protocol-v4/product-projection.ts` 的分工：
 * runtime 只负责"发生了什么"（模型流事实、四类工具事件），本类负责
 * "这对行意味着什么"。
 *
 * 两条结构性不变量（ZCode rows.ts 注释）：
 * - **追加只能进 `state="streaming"` 的行。** 新模型 response 必然新 rowId；
 *   曾经整轮复用同一个文本行，于是"工具调用前后的两段话"被合并成一行，
 *   重放与编辑分支都无从对它操作。
 * - **结构变化换整行（row.upserted），文本增长用 append（row.delta）。**
 *   `output` 是对象（`ToolOutput`），不再是裸字符串。
 *
 * **行归本类所有，会话状态归 SessionRuntime 所有。** 本类不直接改 phase，
 * 通过 writer 通知 runtime——避免同一条状态两处写。
 */

export type NewRowPartial =
  | {
      kind: "turnHeader";
      origin: ConversationRowOf<"turnHeader">["origin"];
      state: ConversationRowOf<"turnHeader">["state"];
      startedAt: number;
      outputTokens?: number;
    }
  | { kind: "userInput"; text: string }
  | {
      kind: "timelineMarker";
      lane?: "assistantWork" | "turnTailBoundary" | "lightBoundary";
      marker: TimelineMarkerPayload;
    }
  | { kind: "assistantText"; text: string; state: AssistantTextRow["state"] }
  | { kind: "reasoning"; text: string; state: ReasoningRow["state"] }
  | {
      kind: "toolCall";
      toolCallId: string;
      toolName: string;
      status: ConversationRowOf<"toolCall">["status"];
      inputText: string;
      input?: unknown;
    }
  | {
      kind: "systemReminder";
      source: ConversationRowOf<"systemReminder">["source"];
      text: string;
      skillsListingDelta?: ConversationRowOf<"systemReminder">["skillsListingDelta"];
    }
  | {
      kind: "subagent";
      parentToolCallId?: string;
      subagentType: string;
      status: ConversationRowOf<"subagent">["status"];
      summaryText: string;
      childSessionId?: string;
      backgrounded?: true;
      workId?: string;
      startedAt?: number;
      endedAt?: number;
    };

export interface TurnProjectionWriter {
  /** 追加一行并广播 `row.appended`。 */
  append(partial: NewRowPartial): ConversationRow;
  /** 整行替换并广播（op 由调用方决定 delta 或 upsert）。 */
  update(row: ConversationRow, op: DeltaOp): void;
  /**
   * 轮内 microcompact 生效（ZCode `MicrocompactBoundary` 事件的等价物）。
   * 行改写与广播由 runtime 委托给 compactor（microcompact 的持久化所有者）。
   */
  onMicrocompact?(payload: MicrocompactPayload): void;
}

export interface TurnUsage {
  inputTokens: number | null;
  outputTokens: number | null;
}

export class TurnProjection implements AgentLoopEvents {
  private readonly toolRows = new Map<string, ConversationRowOf<"toolCall">>();
  private streamingText: AssistantTextRow | null = null;
  private streamingReasoning: ReasoningRow | null = null;
  /** 思考开始时间：settle 时折算成 ReasoningRow.durationMs（ZCode 有该字段）。 */
  private reasoningStartedAt: number | null = null;
  private usage: TurnUsage = { inputTokens: null, outputTokens: null };
  /** 最近一次模型调用的输入 token（上下文窗口占用基线）。 */
  private lastInputTokens: number | null = null;
  /** 最近一次模型调用的输出 token：与 lastInputTokens 配对算上下文占用。 */
  private lastOutputTokens: number | null = null;

  constructor(private readonly writer: TurnProjectionWriter) {}

  currentUsage(): TurnUsage {
    return this.usage;
  }

  /** 工具行号：权限交互的 `anchorRowId` 指向它（null = 找不到行）。 */
  toolRowId(toolCallId: string): number | null {
    return this.toolRows.get(toolCallId)?.rowId ?? null;
  }

  /**
   * 收尾：把仍在流式的行标记为终态。
   *
   * 三种终态必须分开：`complete`（模型说完了）、`interrupted`（用户停止）、
   * `failed`（执行出错）。布尔 `streaming:false` 把三者压成一种，
   * UI 只能猜——而猜错的表现就是"被停止的回答看起来像正常结束"。
   */
  settle(outcome: "complete" | "interrupted" | "failed"): void {
    this.settleReasoning(outcome === "complete" ? "complete" : "interrupted");
    this.settleText(outcome);
    // 收口不变量照 ZCode `closeOpenToolRows`：turn 结束时仍在
    // inputStreaming/pendingApproval/running 的工具行必须有终态。
    // 漏掉这一步时，provider 在 toolCall.start 之后断流（无 scheduled / result / error）
    // 会留下永久"准备中"的行，重连或冷快照后 UI 仍把它当成正在执行。
    this.settleOpenToolRows(outcome);
  }

  /**
   * 把某个工具行置为 `pendingApproval`。
   *
   * 由权限请求驱动（ZCode `onPermissionRequested` 同形），不是工具执行事件：
   * 授权等待属于交互，不属于执行。找不到行时静默返回。
   */
  markToolRowWaitingApproval(toolCallId: string, interactionId: string): void {
    const existing = this.toolRows.get(toolCallId);
    if (!existing) return;
    const next: ConversationRowOf<"toolCall"> = {
      ...existing,
      status: "pendingApproval",
      // 与 pendingInteractions 双向关联；审批结束/工具开跑后清空。
      approvalInteractionId: interactionId,
    };
    this.toolRows.set(toolCallId, next);
    this.writer.update(next, { op: "row.upserted", row: next });
  }

  // ── 模型流事实 ────────────────────────────────────────────────────────────

  onTextDelta(delta: string): void {
    // 正文开始 ⇒ 同一 response 的思考已结束（ZCode：思考与正文是不同的行）。
    this.settleReasoning("complete");

    if (this.streamingText === null) {
      this.streamingText = this.writer.append({
        kind: "assistantText",
        text: delta,
        state: "streaming",
      }) as AssistantTextRow;
      return;
    }
    const next: AssistantTextRow = {
      ...this.streamingText,
      text: this.streamingText.text + delta,
    };
    this.streamingText = next;
    this.writer.update(next, {
      op: "row.delta",
      rowId: next.rowId,
      path: "text",
      append: delta,
    });
  }

  onReasoningDelta(text: string): void {
    if (this.streamingReasoning === null) {
      this.reasoningStartedAt = nowMs();
      this.streamingReasoning = this.writer.append({
        kind: "reasoning",
        text,
        state: "streaming",
      }) as ReasoningRow;
      return;
    }
    const next: ReasoningRow = {
      ...this.streamingReasoning,
      text: this.streamingReasoning.text + text,
    };
    this.streamingReasoning = next;
    this.writer.update(next, {
      op: "row.delta",
      rowId: next.rowId,
      path: "text",
      append: text,
    });
  }

  // ── 工具入参流（ZCode canonical fact `tool_input_*`）────────────────────────

  onToolInputStart(event: { toolCallId: string; toolName: string }): void {
    // 新的模型 response 开始了工具调用 ⇒ 之前的正文/思考都是完整的一段。
    this.settleReasoning("complete");
    this.settleText("complete");

    // 行在参数开始流式时就建立，让用户尽早看到"Agent 正在准备调用哪个工具"。
    const row = this.writer.append({
      kind: "toolCall",
      toolCallId: event.toolCallId,
      toolName: event.toolName,
      status: "inputStreaming",
      inputText: "",
    }) as ConversationRowOf<"toolCall">;
    this.toolRows.set(event.toolCallId, row);
  }

  onToolInputDelta(event: { toolCallId: string; delta: string }): void {
    const existing = this.toolRows.get(event.toolCallId);
    if (!existing) return;
    // 参数文本增长走 row.delta（append 语义），与 ZCode 的
    // `appendStreamingToolInput` 一致：结构没变，只是文本变长。
    const next: ConversationRowOf<"toolCall"> = {
      ...existing,
      inputText: existing.inputText + event.delta,
    };
    this.toolRows.set(event.toolCallId, next);
    this.writer.update(next, {
      op: "row.delta",
      rowId: next.rowId,
      path: "inputText",
      append: event.delta,
    });
  }

  onToolInputEnd(): void {
    // 参数流结束时无需改写行：定稿在 onToolCallScheduled 里一次完成，
    // 这样 inputText 与解析后的 input 不会出现"一半新一半旧"的中间态。
  }

  // ── 执行器事实（ToolCallScheduled / Started / Result / Error）──────────────

  onToolCallScheduled(event: {
    toolCallId: string;
    toolName: string;
    input: unknown;
  }): void {
    const existing = this.toolRows.get(event.toolCallId);
    if (!existing) return;
    const next: ConversationRowOf<"toolCall"> = {
      ...existing,
      toolName: event.toolName,
      input: event.input,
      approvalInteractionId: undefined,
    };
    this.toolRows.set(event.toolCallId, next);
    this.writer.update(next, { op: "row.upserted", row: next });
  }

  onToolCallStarted(event: { toolCallId: string; startedAt: number }): void {
    const existing = this.toolRows.get(event.toolCallId);
    if (!existing) return;
    const next: ConversationRowOf<"toolCall"> = {
      ...existing,
      status: "running",
      startedAt: event.startedAt,
      approvalInteractionId: undefined,
    };
    this.toolRows.set(event.toolCallId, next);
    this.writer.update(next, { op: "row.upserted", row: next });
  }

  onToolCallResult(event: {
    toolCallId: string;
    result: {
      success: boolean;
      content: string;
      error?: { type: string; message: string };
    };
    duration: number;
  }): void {
    const existing = this.toolRows.get(event.toolCallId);
    if (!existing) return;
    // 结果与错误分成两条路径，与 ZCode 的 onToolCallResult / onToolCallError 一致：
    // result 带 output（对象），error 带 error，两者字段不互相妥协。
    const next: ConversationRowOf<"toolCall"> = {
      ...existing,
      status: event.result.success ? "success" : "error",
      output: { text: event.result.content },
      approvalInteractionId: undefined,
      error: event.result.success
        ? undefined
        : {
            code: event.result.error?.type ?? "tool_failed",
            message: event.result.error?.message ?? "Tool execution failed.",
          },
      endedAt: nowMs(),
    };
    this.toolRows.set(event.toolCallId, next);
    this.writer.update(next, { op: "row.upserted", row: next });
  }

  onToolCallError(event: {
    toolCallId: string;
    error: { type: string; message: string; code?: string };
  }): void {
    const existing = this.toolRows.get(event.toolCallId);
    if (!existing) return;
    // 中止与权限拒绝都不是"失败"：
    // - TOOL_CANCELLED：用户点了停止；
    // - permission_denied：用户拒绝授权，工具从未执行。
    // 照 ZCode：两者都收口为 cancelled 并清空 error；画成红色 error 会让用户
    // 以为自己操作错了。
    const cancelled =
      event.error.code === TOOL_CANCELLED_CODE ||
      event.error.code === "permission_denied";
    const error: ToolCallError | undefined = cancelled
      ? undefined
      : {
          code: event.error.code ?? event.error.type,
          message: event.error.message,
        };
    const next: ConversationRowOf<"toolCall"> = {
      ...existing,
      status: cancelled ? "cancelled" : "error",
      error,
      approvalInteractionId: undefined,
      endedAt: nowMs(),
    };
    this.toolRows.set(event.toolCallId, next);
    this.writer.update(next, { op: "row.upserted", row: next });
  }

  onUsage(usage: TurnUsage): void {
    // ZCode v4 `product-projection.ts` 的 turn usage 是**累计值**：一个 turn
    // 可以包含多次 runModelRound（每次工具后继续），每个 streamText 各发一次
    // usage；覆盖式赋值会让带工具的执行只统计最后一轮，turnHeader.outputTokens
    // 与会话累计都系统性偏低。null 表示该轮未上报，不能把已有累计清零。
    const add = (left: number | null, right: number | null): number | null => {
      if (left === null) return right;
      if (right === null) return left;
      return left + right;
    };
    this.usage = {
      inputTokens: add(this.usage.inputTokens, usage.inputTokens),
      outputTokens: add(this.usage.outputTokens, usage.outputTokens),
    };
    // 最近一次模型请求的输入 token = 当时的上下文占用（累计值不能判断窗口）。
    if (usage.inputTokens !== null) this.lastInputTokens = usage.inputTokens;
    if (usage.outputTokens !== null) this.lastOutputTokens = usage.outputTokens;
  }

  /** 最近一次模型请求的输入 token（上下文基线）；没有 usage 时为 null。 */
  latestInputTokens(): number | null {
    return this.lastInputTokens;
  }

  /**
   * 上下文占用 = 最近一次请求的输入 + 该次回复的输出。
   *
   * 照 ZCode `getModelUsageContextTokens`：用量圆环与压缩阈值读同一个值，
   * 只取 inputTokens 会少算这一轮的回复长度——长回复后圆环停在压缩阈值
   * 以下，而下一轮实际已超窗（用户看到"还有空间"却触发了压缩）。
   * 输入缺失时退回 null（不把输出单独当成上下文）。
   */
  latestContextTokens(): number | null {
    if (this.lastInputTokens === null) return null;
    return this.lastInputTokens + (this.lastOutputTokens ?? 0);
  }

  onMicrocompact(payload: MicrocompactPayload): void {
    // 投影不拥有持久化语义（历史行改写属 runtime/repository），只转发边界。
    this.writer.onMicrocompact?.(payload);
  }

  // -------------------------------------------------------------------------

  /**
   * turn 结束时收口仍在进行中的工具行。
   *
   * ZCode v4 `closeOpenToolRows`：turn 终态必须给所有 foreground 未终态
   * tool row 一个终态；用户停止 → cancelled（清 error），失败/正常结束但
   * 行仍开着 → error(`fault.runtime.toolLifecycleIncomplete`)。
   * provider 在 `toolCall.start` 之后断流时不会再发 result/error，没有这一步
   * 行会永远停在 inputStreaming，冷快照恢复后 UI 仍显示"准备中"。
   */
  private settleOpenToolRows(
    outcome: "complete" | "interrupted" | "failed",
  ): void {
    const status: "cancelled" | "error" =
      outcome === "interrupted" ? "cancelled" : "error";
    const endedAt = nowMs();
    for (const [toolCallId, row] of this.toolRows) {
      if (!isOpenToolStatus(row.status)) continue;
      const next: ConversationRowOf<"toolCall"> = {
        ...row,
        status,
        endedAt,
        approvalInteractionId: undefined,
        ...(status === "error"
          ? {
              error: {
                code: "fault.runtime.toolLifecycleIncomplete",
                message: "Tool call ended without a terminal event.",
              },
            }
          : { error: undefined }),
      };
      this.toolRows.set(toolCallId, next);
      this.writer.update(next, { op: "row.upserted", row: next });
    }
  }

  private settleText(state: AssistantTextRow["state"]): void {
    if (this.streamingText === null || this.streamingText.state !== "streaming")
      return;
    const settled: AssistantTextRow = { ...this.streamingText, state };
    // 结算后必须清空：下一段模型 response（工具执行完继续说话）必须新开一行。
    // 旧实现保留 settled 引用，后续 delta 会 append 进已完成的旧行，把
    // "工具前 / 工具后"两段正文合并成一行，破坏 rowId 与 turn 的顺序语义。
    this.streamingText = null;
    this.writer.update(settled, { op: "row.upserted", row: settled });
  }

  private settleReasoning(state: ReasoningRow["state"]): void {
    if (this.streamingReasoning === null) return;
    if (this.streamingReasoning.state !== "streaming") return;
    // 思考耗时只在结算时写一次：ZCode ReasoningRow 的 durationMs 是完成事实，
    // 不是每秒变化的展示状态。首包时间在 onReasoningDelta 里记录。
    const durationMs =
      this.reasoningStartedAt === null
        ? undefined
        : Math.max(0, nowMs() - this.reasoningStartedAt);
    const settled: ReasoningRow = {
      ...this.streamingReasoning,
      state,
      ...(durationMs === undefined ? {} : { durationMs }),
    };
    this.streamingReasoning = null;
    this.reasoningStartedAt = null;
    this.writer.update(settled, { op: "row.upserted", row: settled });
  }
}

/** 与 ZCode `isOpenForegroundToolRow` 同口径：这些状态必须在 turn 结束时收口。 */
function isOpenToolStatus(
  status: ConversationRowOf<"toolCall">["status"],
): boolean {
  return (
    status === "inputStreaming" ||
    status === "pendingApproval" ||
    status === "running"
  );
}
