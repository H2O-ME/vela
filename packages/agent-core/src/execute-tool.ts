import type { PermissionBroker } from "./permission.js";
import type { ToolContext, ToolRegistry } from "./tool.js";
import type { ToolCallPart } from "./provider.js";

/**
 * 单个工具调用的授权与分派。
 *
 * 从 loop 中拆出来的原因：这段逻辑包含三条互不相关的关注点
 * —— 参数解析、权限裁决、错误归一 —— 放在循环里会让主循环的骨架不可读。
 *
 * 回灌给模型的文本统一是结构化 JSON。不用自由文本句子的原因：
 * 模型对 `{ok:false,error:{code}}` 的分支处理明显比自然语言稳定，
 * 而且同一份结构可以同时被日志、UI 与测试复用。
 */

export type ToolErrorCode =
  | "unknown_tool"
  | "invalid_input"
  | "permission_denied"
  | "execution_failed";

export type ToolOutcome =
  | { ok: true; text: string }
  | { ok: false; error: { code: ToolErrorCode; detail?: string } };

const MAX_TOOL_RESULT_CHARS = 30_000;
const TRUNCATION_MARKER = "\n\n[output truncated: too long to include in full]";

const MESSAGES = {
  unknownTool: "The requested tool does not exist. Choose one of the provided tools.",
  invalidInput: "Tool arguments were not valid JSON.",
  permissionDenied: "The user denied permission. Do not retry; ask how to proceed.",
  executionFailed: "Tool invocation failed.",
} as const;

export function encodeOutcome(outcome: ToolOutcome): string {
  return JSON.stringify(outcome);
}

export interface ToolDispatchRequest {
  call: ToolCallPart;
  sessionId: string;
  turnId: string;
  rootPath: string;
  tools: ToolRegistry;
  permissions: PermissionBroker;
  signal: AbortSignal;
}

export async function dispatchToolCall(request: ToolDispatchRequest): Promise<ToolOutcome> {
  const { call } = request;

  const tool = request.tools.get(call.toolName);
  if (!tool) {
    // 模型幻觉出不存在的工具是常见情况，必须作为可读结果回灌，而不是抛错中断整轮。
    return {
      ok: false,
      error: { code: "unknown_tool", detail: MESSAGES.unknownTool },
    };
  }

  // 工具参数由模型产出、经 JSON 解析得到；这里只做形状解析，不做任何字符串拼装。
  let args: unknown;
  try {
    args = call.inputText.trim() ? JSON.parse(call.inputText) : {};
  } catch (error) {
    return {
      ok: false,
      error: { code: "invalid_input", detail: describeError(error) },
    };
  }

  const context: ToolContext = {
    rootPath: request.rootPath,
    sessionId: request.sessionId,
    signal: request.signal,
    reportProgress: () => {
      // 工具进度暂不入行；保留接口以便后续接 toolCall.progress。
    },
  };

  const decision = await request.permissions.request(
    {
      requestId: [request.turnId, call.toolCallId].join(":"),
      sessionId: request.sessionId,
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      sideEffect: tool.sideEffect,
      input: args,
      reason: tool.description,
    },
    request.signal,
  );

  if (decision === "deny") {
    // 拒绝不是错误状态：它是一次正常的、由用户裁决的结果，必须让模型知道并把话说完。
    return {
      ok: false,
      error: { code: "permission_denied", detail: MESSAGES.permissionDenied },
    };
  }

  try {
    const result = await tool.invoke(args, context);
    if (result.isError) {
      return { ok: false, error: { code: "execution_failed", detail: result.text } };
    }
    return { ok: true, text: truncate(result.text, MAX_TOOL_RESULT_CHARS) };
  } catch (error) {
    if (request.signal.aborted) throw error;
    return {
      ok: false,
      error: { code: "execution_failed", detail: describeError(error) },
    };
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function truncate(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return text.substring(0, limit).concat(TRUNCATION_MARKER);
}
