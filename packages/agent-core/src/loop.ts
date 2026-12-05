import type { ToolCallStatus } from "@vela/shared";
import { nowMs } from "@vela/shared";
import type {
  ChatMessage,
  ContentPart,
  ModelProvider,
  StreamEvent,
  ToolCallPart,
} from "./provider.js";
import type { PermissionBroker } from "./permission.js";
import type { ToolContext, ToolRegistry } from "./tool.js";
import type { ReadFileStateMap } from "./read-state.js";
import {
  dispatchToolCall,
  encodeOutcome,
  type ToolOutcome,
} from "./execute-tool.js";
import {
  maybeMicrocompact,
  type MicrocompactPayload,
  type MicrocompactPolicyConfig,
} from "./microcompact.js";

/**
 * Agent 主循环。
 *
 * 核心骨架只有一件事：**反复调用模型，直到它不再要求工具**。
 *
 *   组装消息 → 流式请求模型 → 累积文本/工具调用
 *      → 无工具调用：结束
 *      → 有工具调用：逐个授权 + 分派 → 把结果追加为 tool 消息 → 回到第一步
 *
 * 对齐 ZCode `runtime/methods/turn-loop.ts` 的骨架（`while(true)` + 每轮重建工具清单
 * + 完整工具批次处理完再进入下一轮）。ZCode 在此之上还叠了 compaction、hooks、skills、
 * 子代理等机制；Vela 先保证骨架正确、可中断、事件可观察，再按真实需求增补。
 *
 * ## 事件契约（严格对齐 ZCode，不做合并）
 *
 * ZCode 把工具生命周期拆成**两套互不重叠的事件**，Vela 保持同样的拆分：
 *
 *   模型流事实（ZCode: canonical fact `tool_input_*`）
 *     onToolInputStart  → 建行，status = inputStreaming
 *     onToolInputDelta  → row.delta 追加 inputText
 *     onToolInputEnd    → 结束流式参数
 *
 *   执行器事实（ZCode: `ToolCallScheduled / Started / Result / Error`）
 *     onToolCallScheduled → 参数已定稿（含解析后的 input）
 *     onToolCallStarted   → status = running，记 startedAt
 *     onToolCallResult    → status = success|error，写 output，记 endedAt
 *     onToolCallError     → status = error|cancelled，记 error 与 endedAt
 *
 * 为什么不能合并成"一个 status 事件 + 一个 settled 事件"：ZCode 的
 * `product-projection.ts` 里 `onToolCallResult` 与 `onToolCallError` 走的是**不同的
 * 字段路径**（result 带 `result.content/truncated`，error 带 `error.type/code`，
 * 且只有 error 路径会把 `TOOL_CANCELLED` 翻译成 cancelled）。合并后这两条路径
 * 的信息必然互相妥协，迟早丢字段。
 *
 * `pendingApproval` 不在本组事件里：ZCode 由 `PermissionRequested` 投影
 * （见 `onPermissionRequested`），Vela 对应的是 `SessionRuntime` 的
 * `pendingInteractions` 状态投影。授权等待属于"交互"，不属于"工具执行"，
 * 混在一起会让"谁来推进状态"变成两处都能写。
 *
 * 安全边界：
 * - 工具调用前必须先获得 broker 裁决；裁决结果只有 allow / deny 两类走向。
 * - 每一步都检查 abort，保证 UI 的"停止"能立即生效，而不是等当前网络请求超时。
 */

export type FinishReason = Extract<StreamEvent, { type: "finish" }>["reason"];

export interface ToolCallScheduledEvent {
  toolCallId: string;
  toolName: string;
  /** 已解析的入参；参数不是合法 JSON 时为 null（ZCode 同名字段 `input: unknown`）。 */
  input: unknown;
}

/** 器执行结果，形状照 ZCode `ToolResultPayload` 的可搬运子集。 */
export interface ToolResultEvent {
  success: boolean;
  content: string;
  error?: { type: string; message: string; code?: string };
  truncated?: boolean;
}

export interface ToolCallResultEvent {
  toolCallId: string;
  result: ToolResultEvent;
  duration: number;
}

export interface ToolCallErrorEvent {
  toolCallId: string;
  error: { type: string; message: string; code?: string };
}

export interface AgentLoopEvents {
  onTextDelta(text: string): void;
  onReasoningDelta(text: string): void;

  /** 模型开始产出工具调用（ZCode canonical fact `tool_input_start`）。 */
  onToolInputStart(event: { toolCallId: string; toolName: string }): void;
  /** 工具参数流式增量（ZCode `tool_input_delta`）。 */
  onToolInputDelta(event: { toolCallId: string; delta: string }): void;
  /** 工具参数流结束（ZCode `tool_input_end`）。 */
  onToolInputEnd(event: { toolCallId: string }): void;

  /** 参数定稿（ZCode `ToolCallScheduled`）。 */
  onToolCallScheduled(event: ToolCallScheduledEvent): void;
  /** 开始执行（ZCode `ToolCallStarted`）。 */
  onToolCallStarted(event: { toolCallId: string; startedAt: number }): void;
  /** 执行有结果（ZCode `ToolCallResult`）。success=false 时仍需写 output 与 error。 */
  onToolCallResult(event: ToolCallResultEvent): void;
  /** 执行本身失败（ZCode `ToolCallError`）；中止走 cancelled 语义。 */
  onToolCallError(event: ToolCallErrorEvent): void;

  /**
   * 轮内 microcompact 生效（ZCode `MicrocompactBoundary` 事件的 Vela 等价物）。
   * runtime 用 payload 持久化清理结果并推送行更新；缺省实现只影响内存。
   */
  onMicrocompact?(payload: MicrocompactPayload): void;

  onUsage(usage: {
    inputTokens: number | null;
    outputTokens: number | null;
  }): void;
}

export interface RunTurnInput {
  sessionId: string;
  turnId: string;
  rootPath: string;
  systemPrompt: string;
  /** 已有对话历史（不含本轮输入）。 */
  history: ChatMessage[];
  userInput: string;
  /**
   * 本轮用户消息的完整内容（文本 + 图片 parts）。
   *
   * 纯文本输入保持 `userInput` 一种表示；带图片时由装配层预先构造 parts，
   * agent loop 不关心附件从哪来（不碰磁盘、不认识附件服务）。
   */
  userContent?: ContentPart[];
  provider: ModelProvider;
  tools: ToolRegistry;
  /**
   * 每次模型请求前刷新工具表（ZCode tools/list_changed 的轮内重建）。
   * 返回的新表同时用于本轮的 schema 下发与工具分派；缺省沿用 `tools`。
   * 只做廉价的"判定 + 换表"，不要在这里做 IO。
   */
  refreshTools?: () => ToolRegistry;
  /**
   * 轮内 microcompact（ZCode LocalToolResultClear 同策略，见 microcompact.ts）。
   *
   * 每次模型请求前应用一次：token 压力或空闲触发时，把较早的可压缩工具结果
   * 替换为占位符。缺省关闭；thresholdTokens 由 runtime 按
   * buildDefaultMicrocompactThreshold(resolveCompactThreshold(contextWindow)) 计算。
   */
  microcompact?: MicrocompactPolicyConfig;
  /** 上一轮 assistant 完成时间（microcompact 的空闲触发依据）；缺省不做时间触发。 */
  lastAssistantCompletedAtMs?: number;
  permissions: PermissionBroker;
  signal: AbortSignal;
  events: AgentLoopEvents;
  /**
   * 会话级已读文件状态。runtime 跨 turn 复用同一张 map；
   * 不传时本轮使用临时 map（只保证 turn 内 Read→Edit 生效）。
   */
  readFileState?: ReadFileStateMap;
  /** 本轮文件写入 checkpoint 上报；runtime 用它汇总轮尾文件变更与撤销数据。 */
  recordFileChange?: ToolContext["recordFileChange"];
  prepareFileChange?: ToolContext["prepareFileChange"];
  /** 会话任务清单读写（TodoRead / TodoWrite）。 */
  readTodos?: ToolContext["readTodos"];
  writeTodos?: ToolContext["writeTodos"];
  /** 单轮内最多允许的模型往返次数。**默认不设上限**（ZCode 的 turn loop 是 while(true)）。 */
  maxSteps?: number;
}

/** ZCode 的 `CoreErrorType.ToolCancelled` 对应值，用于把中止翻译成 cancelled。 */
export const TOOL_CANCELLED_CODE = "TOOL_CANCELLED";

export class AgentStepLimitError extends Error {
  readonly maxSteps: number;

  constructor(maxSteps: number) {
    super("Agent loop exceeded max steps");
    this.name = "AgentStepLimitError";
    this.maxSteps = maxSteps;
  }
}

/**
 * 输出 token 续写（ZCode `runtime/methods/turn-output-token-continuation.ts`）。
 *
 * finish=length 表示模型输出被输出上限截断，不是失败：保留已产出的 partial，
 * 追加一条隐藏的用户提醒让它"从中断处接着写"，最多 3 次。提示词照 ZCode
 * 原文 —— 不道歉、不复述、从截断点继续。
 */
export const OUTPUT_TOKEN_CONTINUE_PROMPT =
  "Output token limit hit. Resume directly — no apology, no recap of what you were doing. Pick up mid-thought if that is where the cut happened. Break remaining work into smaller pieces.";

export const OUTPUT_TOKEN_LIMIT_ERROR_MESSAGE =
  "The model's response exceeded the output token maximum.";

const MAX_OUTPUT_TOKEN_CONTINUATIONS = 3;

/** 3 次续写全部再次截断后按输出上限报错，不再无限探测（ZCode 同上限）。 */
export class OutputTokenLimitError extends Error {
  constructor() {
    super(OUTPUT_TOKEN_LIMIT_ERROR_MESSAGE);
    this.name = "OutputTokenLimitError";
  }
}

export async function runTurn(input: RunTurnInput): Promise<void> {
  const messages: ChatMessage[] = [
    ...input.history,
    {
      role: "user",
      content:
        input.userContent && input.userContent.length > 0
          ? input.userContent
          : input.userInput,
    },
  ];
  const readFileState = input.readFileState ?? new Map();

  // 轮次上限默认不设：ZCode `runtime/methods/turn-loop.ts` 是 `while (true)`，
  // 靠 abort 信号、上下文预算与用户停止收口，而不是固定轮数。
  // 曾经写死 40 轮 —— 那是自造策略，会让合法的长任务在正常执行中被误杀。
  // `maxSteps` 只保留给测试与显式防护使用。
  // 工具表按模型请求刷新（ZCode tools/list_changed 轮内重建）：MCP 服务器
  // 在轮内通知工具变化或新连上时，下一次模型请求就能看到新表，而不是等下一轮。
  let activeTools = input.tools;
  let outputTokenContinuations = 0;
  for (let step = 0; ; step += 1) {
    if (input.maxSteps !== undefined && step >= input.maxSteps) {
      throw new AgentStepLimitError(input.maxSteps);
    }
    throwIfAborted(input.signal);
    activeTools = input.refreshTools?.() ?? activeTools;

    // 轮内 microcompact（ZCode microcompactIfNeeded 同时机：每次模型请求前）。
    // 触发时整体替换内存消息（保持同一数组引用，后续 append 仍落在数组上），
    // payload 经 events 上报，由 runtime 决定持久化。
    if (input.microcompact) {
      const result = maybeMicrocompact({
        messages,
        config: input.microcompact,
        lastAssistantCompletedAtMs: input.lastAssistantCompletedAtMs,
      });
      if (result.payload) {
        messages.length = 0;
        messages.push(...result.messages);
        input.events.onMicrocompact?.(result.payload);
      }
    }

    const round = await runModelRound(messages, input, activeTools);
    // 流结束后再查一次 abort：Stop 可能恰好落在最后一个 chunk 与收尾之间，
    // 只看事件循环内的检查会让整轮被标成 completed。
    throwIfAborted(input.signal);

    // 助手回合必须整体入历史，包含文本与工具调用，顺序与模型输出一致。
    const parts: ContentPart[] = [];
    const text = round.assistantText.join("");
    if (text) parts.push({ type: "text", text });
    for (const call of round.toolCalls.values()) parts.push(call);
    if (parts.length > 0) messages.push({ role: "assistant", content: parts });

    // 没有工具调用即为终点。某些 Provider 在带工具调用时仍返回 stop，
    // 因此以"是否真的有工具调用"为准。
    //
    // `length`（输出被截断）照 ZCode output-token continuation 处理：保留
    // partial（上方已入历史），追加一条隐藏的用户提醒让它从中断处继续，
    // 不向模型原文里注入提示。3 次续写仍截断则按输出上限报错。
    if (round.toolCalls.size === 0) {
      if (round.finishReason === "length") {
        if (outputTokenContinuations < MAX_OUTPUT_TOKEN_CONTINUATIONS) {
          outputTokenContinuations += 1;
          messages.push({
            role: "user",
            content: OUTPUT_TOKEN_CONTINUE_PROMPT,
          });
          continue;
        }
        throw new OutputTokenLimitError();
      }
      return;
    }

    // 工具执行顺序：
    // - 连续且 concurrentSafe 的只读工具并行（最多 4 个），提交顺序仍按模型输出；
    // - 写文件 / 命令 / TodoWrite 串行，保证用户看到的执行顺序与模型意图一致
    //   （ZCode `tool/scheduler.ts` 的依赖分组是完整版；Vela 先按只读性分批）。
    const calls = [...round.toolCalls.values()];
    for (let index = 0; index < calls.length; ) {
      throwIfAborted(input.signal);
      const batch: typeof calls = [];
      while (index < calls.length && batch.length < 4) {
        const call = calls[index];
        if (call === undefined) break;
        if (activeTools.get(call.toolName)?.concurrentSafe !== true) break;
        batch.push(call);
        index += 1;
      }

      if (batch.length > 1) {
        const outcomes = await Promise.all(
          batch.map((call) =>
            executeToolCall(call, input, activeTools, readFileState),
          ),
        );
        for (let offset = 0; offset < batch.length; offset += 1) {
          const call = batch[offset]!;
          const outcome = outcomes[offset]!;
          messages.push({
            role: "tool",
            content: encodeOutcome(outcome),
            toolCallId: call.toolCallId,
            toolName: call.toolName,
            isError: !outcome.ok,
          });
        }
        continue;
      }

      if (batch.length === 1) {
        const call = batch[0]!;
        const outcome = await executeToolCall(
          call,
          input,
          activeTools,
          readFileState,
        );
        messages.push({
          role: "tool",
          content: encodeOutcome(outcome),
          toolCallId: call.toolCallId,
          toolName: call.toolName,
          isError: !outcome.ok,
        });
        continue;
      }

      const call = calls[index]!;
      index += 1;
      const outcome = await executeToolCall(
        call,
        input,
        activeTools,
        readFileState,
      );
      messages.push({
        role: "tool",
        content: encodeOutcome(outcome),
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        isError: !outcome.ok,
      });
    }
  }
}

/**
 * 单个工具调用：分派 + 报告执行器事件。
 *
 * 终态必须无条件上报：授权被拒、参数非法、执行抛错、用户中止都是"行必须收口"
 * 的路径。少发一处的表现是 UI 永远转圈，而用户完全不知道 Agent 已经停了。
 *
 * 分派走 `ToolCallResult` / `ToolCallError` 两条，与 ZCode 一致：
 * - 工具**返回了结果**（成功，或 isError 的业务失败）→ `onToolCallResult`，
 *   `success` 标记结果；业务失败仍带 output 与结构化 error。
 * - 工具**没有跑完**（未注册 / 参数非法 / 授权被拒 / handler 抛错 / 中止）
 *   → `onToolCallError`。
 */
async function executeToolCall(
  call: ToolCallPart,
  input: RunTurnInput,
  tools: ToolRegistry,
  readFileState: ReadFileStateMap,
): Promise<ToolOutcome> {
  const startedAt = nowMs();
  let started = false;

  const reportStart = (): void => {
    if (started) return;
    started = true;
    input.events.onToolCallStarted({ toolCallId: call.toolCallId, startedAt });
  };

  try {
    const outcome = await dispatchToolCall({
      call,
      sessionId: input.sessionId,
      turnId: input.turnId,
      rootPath: input.rootPath,
      tools,
      permissions: input.permissions,
      signal: input.signal,
      readFileState,
      ...(input.recordFileChange
        ? { recordFileChange: input.recordFileChange }
        : {}),
      ...(input.prepareFileChange ? { prepareFileChange: input.prepareFileChange } : {}),
      ...(input.readTodos ? { readTodos: input.readTodos } : {}),
      ...(input.writeTodos ? { writeTodos: input.writeTodos } : {}),
      onBeforeInvoke: reportStart,
    });

    // 事件路由照 ZCode `call-runner.ts` 的二分：
    // - 工具返回成功 → ToolCallResult(success:true)
    // - 工具返回业务失败（isError / 非零退出）→ ToolCallResult(success:false)
    // - 未执行成功（未注册 / 参数非法 / 权限拒绝 / handler 抛错）→ ToolCallError
    if (outcome.ok) {
      input.events.onToolCallResult({
        toolCallId: call.toolCallId,
        result: { success: true, content: outcome.text },
        duration: nowMs() - startedAt,
      });
      return outcome;
    }

    if (outcome.error.disposition === "result") {
      const detail = outcome.error.detail ?? "";
      input.events.onToolCallResult({
        toolCallId: call.toolCallId,
        result: {
          success: false,
          content: detail,
          error: { type: outcome.error.code, message: detail },
        },
        duration: nowMs() - startedAt,
      });
      return outcome;
    }

    input.events.onToolCallError({
      toolCallId: call.toolCallId,
      error: {
        type: outcome.error.code,
        message: outcome.error.detail ?? outcome.error.code,
        code: outcome.error.code,
      },
    });
    return outcome;
  } catch (error) {
    if (input.signal.aborted) {
      // 中止即用户意图：ZCode 用 `TOOL_CANCELLED` 让投影把它翻成 cancelled，
      // 而不是 error —— 否则用户点了"停止"，界面却显示一条红色失败。
      input.events.onToolCallError({
        toolCallId: call.toolCallId,
        error: {
          type: "ToolCancelled",
          message: "Tool cancelled",
          code: TOOL_CANCELLED_CODE,
        },
      });
    } else {
      input.events.onToolCallError({
        toolCallId: call.toolCallId,
        error: {
          type: "ToolFailed",
          message: error instanceof Error ? error.message : String(error),
        },
      });
    }
    throw error;
  }
}

interface ModelRound {
  assistantText: string[];
  toolCalls: Map<string, ToolCallPart>;
  finishReason: FinishReason;
}

async function runModelRound(
  messages: ChatMessage[],
  input: RunTurnInput,
  tools: ToolRegistry,
): Promise<ModelRound> {
  const assistantText: string[] = [];
  const toolCalls = new Map<string, ToolCallPart>();
  // 参数文本按 toolCallId 累积，供 onToolCallScheduled 解析后一并上报，
  // 与 ZCode 的 `tool_input_delta` / `finalizeStreamingToolInput` 分工一致。
  const inputTexts = new Map<string, string>();
  /** SDK 给定的最终入参；存在时优先于增量文本解析。 */
  const finalInputs = new Map<string, unknown>();

  const stream = input.provider.streamChat({
    messages,
    tools: tools.schemas(),
    systemPrompt: input.systemPrompt,
    signal: input.signal,
  });

  let finalReason: FinishReason | undefined;
  for await (const event of stream) {
    throwIfAborted(input.signal);
    switch (event.type) {
      case "text.delta":
        assistantText.push(event.text);
        input.events.onTextDelta(event.text);
        break;
      case "reasoning.delta":
        input.events.onReasoningDelta(event.text);
        break;
      case "toolCall.start":
        toolCalls.set(event.toolCallId, {
          type: "toolCall",
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          inputText: "",
        });
        inputTexts.set(event.toolCallId, "");
        input.events.onToolInputStart({
          toolCallId: event.toolCallId,
          toolName: event.toolName,
        });
        break;
      case "toolCall.delta": {
        const part = toolCalls.get(event.toolCallId);
        if (part) part.inputText += event.inputTextDelta;
        inputTexts.set(
          event.toolCallId,
          (inputTexts.get(event.toolCallId) ?? "") + event.inputTextDelta,
        );
        input.events.onToolInputDelta({
          toolCallId: event.toolCallId,
          delta: event.inputTextDelta,
        });
        break;
      }
      case "toolCall.input":
        // Provider 已经给出校验/修复后的对象：以它为准，覆盖增量文本拼接的结果。
        finalInputs.set(event.toolCallId, event.input);
        break;
      case "toolCall.end":
        input.events.onToolInputEnd({ toolCallId: event.toolCallId });
        break;
      case "usage":
        input.events.onUsage({
          inputTokens: event.inputTokens,
          outputTokens: event.outputTokens,
        });
        break;
      case "finish":
        finalReason = event.reason;
        break;
    }
  }

  // 工具参数可能先于结束原因到达。被截断的回复即使已有完整 JSON，也不能开始执行。
  if (finalReason === "content-filter") throw new Error("content_filter");
  if (!finalReason || finalReason === "error") throw new Error("模型未正常完成响应，本次工具未执行。");
  if (finalReason === "length" && toolCalls.size > 0) throw new Error("工具调用被输出长度限制截断，本次工具未执行。");
  if (finalReason === "toolUse" && toolCalls.size === 0) throw new Error("模型声明调用工具，但没有提供工具调用。");

  // 参数定稿：ZCode 在 `tool_call` 事实到达时投递 ToolCallScheduled，携带解析后的 input。
  for (const call of toolCalls.values()) {
    const finalInput = finalInputs.get(call.toolCallId);
    if (finalInput !== undefined) {
      // 历史里的 assistant tool-call 也必须与定稿入参一致，否则下一轮
      // provider 看到的调用与执行时使用的参数不同。
      call.inputText = JSON.stringify(finalInput);
    }
    input.events.onToolCallScheduled({
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      input:
        finalInput !== undefined
          ? finalInput
          : safeParseInput(inputTexts.get(call.toolCallId) ?? ""),
    });
  }

  return { assistantText, toolCalls, finishReason: finalReason };
}

function safeParseInput(inputText: string): unknown {
  if (!inputText.trim()) return null;
  try {
    return JSON.parse(inputText);
  } catch {
    // 坏 JSON 不在这里报错：参数解析失败由 dispatchToolCall 统一处理成 invalid_input，
    // 投影层只需要知道"没有可用入参"。
    return null;
  }
}

/** 与 shared 的状态枚举保持同源引用，避免两处枚举各自漂移。 */
export type ToolRowStatus = ToolCallStatus;

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException("Turn aborted", "AbortError");
}
