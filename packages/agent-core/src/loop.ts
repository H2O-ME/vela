import type { ConversationRowOf } from "@vela/shared";
import type {
  ChatMessage,
  ContentPart,
  ModelProvider,
  ToolCallPart,
} from "./provider.js";
import type { PermissionBroker } from "./permission.js";
import type { ToolRegistry } from "./tool.js";
import { dispatchToolCall, encodeOutcome } from "./execute-tool.js";

/**
 * Agent 主循环。
 *
 * 核心骨架只有一件事：**反复调用模型，直到它不再要求工具**。
 *
 *   组装消息 → 流式请求模型 → 累积文本/工具调用
 *      → 无工具调用：结束
 *      → 有工具调用：逐个授权 + 分派 → 把结果追加为 tool 消息 → 回到第一步
 *
 * 对齐 ZCode `runtime/methods/turn-loop.ts` 的核心结构（`while(true)` + 每轮重建
 * 工具清单 + 完整工具批次处理完再进入下一轮）。ZCode 在此之上还叠了 compaction、
 * hooks、skills、子代理、off-peak 换票等机制；这些属于产品成熟期的复杂度，
 * Vela 先保证骨架正确、可中断、事件可观察，再按真实需求增补。
 *
 * 安全边界：
 * - 工具调用前必须先获得 broker 裁决；裁决结果只有 allow / deny 两类走向。
 * - 每一步都检查 abort，保证 UI 的"停止"能立即生效，而不是等当前网络请求超时。
 */

export type FinishReason = "stop" | "toolUse" | "length" | "error";

export interface AgentLoopEvents {
  onTextDelta(text: string): void;
  onReasoningDelta(text: string): void;
  onRowAppended(row: ConversationRowOf<"toolCall">): void;
  onRowUpdated(row: ConversationRowOf<"toolCall">): void;
  onUsage(usage: { inputTokens: number | null; outputTokens: number | null }): void;
}

export interface RunTurnInput {
  sessionId: string;
  turnId: string;
  rootPath: string;
  systemPrompt: string;
  /** 已有对话历史（不含本轮输入）。 */
  history: ChatMessage[];
  userInput: string;
  provider: ModelProvider;
  tools: ToolRegistry;
  permissions: PermissionBroker;
  signal: AbortSignal;
  events: AgentLoopEvents;
  /** 单轮内最多允许的模型往返次数，防止模型陷入工具死循环。 */
  maxSteps?: number;
}

const DEFAULT_MAX_STEPS = 40;
const LENGTH_LIMIT_MARKER = "\n\n_(output reached length limit)_";

export class AgentStepLimitError extends Error {
  readonly maxSteps: number;

  constructor(maxSteps: number) {
    super("Agent loop exceeded max steps");
    this.name = "AgentStepLimitError";
    this.maxSteps = maxSteps;
  }
}

export async function runTurn(input: RunTurnInput): Promise<void> {
  const messages: ChatMessage[] = [...input.history, { role: "user", content: input.userInput }];
  const maxSteps = input.maxSteps ?? DEFAULT_MAX_STEPS;

  for (let step = 0; step < maxSteps; step += 1) {
    throwIfAborted(input.signal);

    const round = await runModelRound(messages, input);

    // 助手回合必须整体入历史，包含文本与工具调用，顺序与模型输出一致。
    const parts: ContentPart[] = [];
    const text = round.assistantText.join("");
    if (text) parts.push({ type: "text", text });
    for (const call of round.toolCalls.values()) parts.push(call);
    if (parts.length > 0) messages.push({ role: "assistant", content: parts });

    // 没有工具调用即为终点。finishReason 只用于诊断，不改变控制流：
    // 某些 Provider 在带工具调用时仍返回 stop，因此以"是否真的有工具调用"为准。
    if (round.toolCalls.size === 0) {
      if (round.finishReason === "length") input.events.onTextDelta(LENGTH_LIMIT_MARKER);
      return;
    }

    for (const call of round.toolCalls.values()) {
      throwIfAborted(input.signal);
      const outcome = await dispatchToolCall({
        call,
        sessionId: input.sessionId,
        turnId: input.turnId,
        rootPath: input.rootPath,
        tools: input.tools,
        permissions: input.permissions,
        signal: input.signal,
      });
      messages.push({
        role: "tool",
        content: encodeOutcome(outcome),
        toolCallId: call.toolCallId,
        toolName: call.toolName,
      });
    }
  }

  throw new AgentStepLimitError(maxSteps);
}

interface ModelRound {
  assistantText: string[];
  toolCalls: Map<string, ToolCallPart>;
  finishReason: FinishReason;
}

async function runModelRound(messages: ChatMessage[], input: RunTurnInput): Promise<ModelRound> {
  const assistantText: string[] = [];
  const toolCalls = new Map<string, ToolCallPart>();
  let finishReason: FinishReason = "stop";

  const stream = input.provider.streamChat({
    messages,
    tools: input.tools.schemas(),
    systemPrompt: input.systemPrompt,
    signal: input.signal,
  });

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
        input.events.onRowAppended(createPendingToolRow(event.toolCallId, event.toolName));
        break;
      case "toolCall.delta": {
        const part = toolCalls.get(event.toolCallId);
        if (part) part.inputText += event.inputTextDelta;
        break;
      }
      case "toolCall.end":
        break;
      case "usage":
        input.events.onUsage({
          inputTokens: event.inputTokens,
          outputTokens: event.outputTokens,
        });
        break;
      case "finish":
        finishReason = event.reason;
        break;
    }
  }

  return { assistantText, toolCalls, finishReason };
}

/** 工具行在参数流式期间就已存在，让用户尽早看到"Agent 正在准备调用哪个工具"。 */
function createPendingToolRow(
  toolCallId: string,
  toolName: string,
): ConversationRowOf<"toolCall"> {
  return {
    rowId: 0,
    sessionId: "",
    turnId: "",
    kind: "toolCall",
    createdAt: 0,
    toolCallId,
    toolName,
    status: "inputStreaming",
    inputText: "",
    input: null,
    output: null,
    error: null,
    startedAt: null,
    endedAt: null,
  };
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException("Turn aborted", "AbortError");
}
