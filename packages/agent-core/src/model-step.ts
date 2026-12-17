import type { ChatMessage, StreamEvent, ToolSchema } from "./provider.js";
import type { RunTurnInput } from "./loop.js";
import type { ToolRegistry } from "./tool.js";

export interface ModelStepContext {
  /** 输入包含本轮用户消息、已执行的工具和返回值，替换时保留配对关系。 */
  prepare(messages: readonly ChatMessage[], tools: ToolSchema[], retry?: { error: unknown }): Promise<{
    replacement?: ChatMessage[];
    maxTokens?: number;
  } | null>;
  committed(messages: readonly ChatMessage[], usage?: Extract<StreamEvent, { type: "usage" }>): void;
  historyChanged(): void;
}

export interface ModelAttempt {
  maxTokens?: number;
  onEvent(event: StreamEvent): void;
}

/** 重试边界仅是一轮模型请求。任何可见输出或工具参数已经投递后，禁止重放。 */
export async function runModelStep<T>(
  messages: ChatMessage[], input: RunTurnInput, tools: ToolRegistry,
  run: (messages: ChatMessage[], input: RunTurnInput, tools: ToolRegistry, attempt: ModelAttempt) => Promise<T>,
) {
  const context = input.context;
  let retry: { error: unknown } | undefined;
  while (true) {
    input.signal.throwIfAborted();
    const budget = context && await context.prepare(messages, tools.schemas(), retry);
    if (retry && !budget?.replacement) throw retry.error;
    if (budget?.replacement) messages.splice(0, messages.length, ...budget.replacement);
    input.signal.throwIfAborted();
    let emitted = false;
    let usage: Extract<StreamEvent, { type: "usage" }> | undefined;
    try {
      const round = await run(messages, input, tools, {
        maxTokens: budget?.maxTokens,
        onEvent(event) {
          if (event.type === "usage") usage = event;
          if (event.type !== "finish") emitted = true;
        },
      });
      return { round, usage };
    } catch (error) {
      if (!context || retry || input.signal.aborted || emitted) throw error;
      retry = { error };
    }
  }
}
