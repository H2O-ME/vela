import type { PermissionBroker } from "./permission.js";
import { createId } from "@vela/shared";
import type { ToolContext, ToolRegistry } from "./tool.js";
import type { ToolCallPart } from "./provider.js";
import type { ReadFileStateMap } from "./read-state.js";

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

/**
 * 失败最终落在哪条事件上。
 *
 * 对齐 ZCode 的二分（`tool/executor/call-runner.ts`）：
 * - `result`：工具**返回了**失败结果（`isError` / 非零退出码 / MCP `isError`）。
 *   走 `ToolCallResult { success: false }`，因为这是"执行完成并有输出"。
 * - `error`：工具**没有跑完**（未注册、参数非法、权限拒绝、handler 抛错）。
 *   走 `ToolCallError`，携带结构化 error。
 *
 * 两者不能合并：ZCode 里 `ToolCallError` 会触发 Projection 的 cancelled 判定
 * 与 error 字段路径，而 `ToolCallResult` 走 result.content/truncated 路径。
 * 合并后必然丢字段，且中止会被误画成红色失败。
 */
export type ToolFailureDisposition = "result" | "error";

export interface ToolFailure {
  code: ToolErrorCode;
  detail?: string;
  disposition: ToolFailureDisposition;
}

export type ToolOutcome =
  | { ok: true; text: string }
  | { ok: false; error: ToolFailure };

/**
 * 工具结果预算。
 *
 * 照 ZCode `tool/executor/result-serialization.ts` 的默认值：
 * `maxModelBytes: 100_000`、`strategy: "truncate"`。按**字节**而不是字符，
 * 因为中英文混排时字符数无法代表真实上下文占用。
 *
 * 与 ZCode 的差异：ZCode 允许每个工具声明 `resultBudget`（Read 25k tokens、
 * Grep 按字节、Bash 走 artifact），Vela 还没有 per-tool 预算，先统一用默认值。
 * 等工具需要独立预算时再加 `AgentTool.resultBudget`，而不是在这里堆特判。
 */
const DEFAULT_MAX_RESULT_BYTES = 100_000;

const MESSAGES = {
  unknownTool:
    "The requested tool does not exist. Choose one of the provided tools.",
  invalidInput: "Tool arguments were not valid JSON.",
  permissionDenied:
    "The user denied permission. Do not retry; ask how to proceed.",
  executionFailed: "Tool invocation failed.",
} as const;

export function encodeOutcome(outcome: ToolOutcome): string {
  if (outcome.ok) return JSON.stringify({ ok: true, text: outcome.text });
  // `disposition` 是执行器内部的路由信息，不喂给模型：
  // 对模型而言"工具失败"只有一种语义，多一个字段只会诱发它去猜事件类型。
  const { code, detail } = outcome.error;
  return JSON.stringify({
    ok: false,
    error: detail === undefined ? { code } : { code, detail },
  });
}

/**
 * 执行前回调。
 *
 * 对应 ZCode `ToolCallStartedPayload` 的投递时机：**handler 动手之前**发出，
 * 因此订阅者能在第一个字节落盘前知道"要写了"（ZCode 注释原文）。
 *
 * 不在这里报告"等待授权"：那是交互事件（ZCode 由 `PermissionRequested` 投影），
 * 不属于工具执行。Vela 的授权等待由 `SessionRuntime.events.onDidRequestPermission`
 * 推进，避免同一条状态被两处写。
 */
export interface ToolDispatchRequest {
  call: ToolCallPart;
  sessionId: string;
  turnId: string;
  rootPath: string;
  tools: ToolRegistry;
  permissions: PermissionBroker;
  signal: AbortSignal;
  /** 会话级已读状态；runtime 跨 turn 持有。缺省时使用本轮临时 map。 */
  readFileState?: ReadFileStateMap;
  /** 文件写入 checkpoint 上报；缺省时工具不记录（单元测试 / 无撤销场景）。 */
  recordFileChange?: ToolContext["recordFileChange"];
  prepareFileChange?: ToolContext["prepareFileChange"];
  /** 会话任务清单读写；缺省时 Todo 工具返回空清单。 */
  readTodos?: ToolContext["readTodos"];
  writeTodos?: ToolContext["writeTodos"];
  /** 即将调用 invoke 之前触发一次；抛错不影响执行（观察者异常不该中断 Agent）。 */
  onBeforeInvoke?(): void;
}

export async function dispatchToolCall(
  request: ToolDispatchRequest,
): Promise<ToolOutcome> {
  const { call } = request;

  const tool = request.tools.get(call.toolName);
  if (!tool) {
    // 模型幻觉出不存在的工具是常见情况，必须作为可读结果回灌，而不是抛错中断整轮。
    return {
      ok: false,
      error: {
        code: "unknown_tool",
        detail: MESSAGES.unknownTool,
        disposition: "error",
      },
    };
  }

  // 工具参数由模型产出、经 JSON 解析得到；这里只做形状解析，不做任何字符串拼装。
  let args: unknown;
  try {
    args = call.inputText.trim() ? JSON.parse(call.inputText) : {};
  } catch (error) {
    return {
      ok: false,
      error: {
        code: "invalid_input",
        detail: describeError(error),
        disposition: "error",
      },
    };
  }

  let context: ToolContext = {
    rootPath: request.rootPath,
    sessionId: request.sessionId,
    toolCallId: call.toolCallId,
    signal: request.signal,
    onReadAccessReady: reportStart,
    requestExternalRead: async (scope) => {
      request.signal.throwIfAborted();
      const decision = await request.permissions.request({
        requestId: createId("per"),
        sessionId: request.sessionId,
        turnId: request.turnId,
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        sideEffect: "read",
        needsApproval: true,
        input: args,
        reason: "工具申请读取项目外的" + (scope.kind === "file" ? "文件" : "目录"),
        externalRead: scope,
      }, request.signal);
      request.signal.throwIfAborted();
      if (decision !== "allow") throw new ExternalReadDeniedError(MESSAGES.permissionDenied);
    },
    reportProgress: () => {
      // 工具进度暂不入行；保留接口以便后续接 toolCall.progress。
    },
    readFileState: request.readFileState ?? new Map(),
    ...(request.prepareFileChange ? { prepareFileChange: request.prepareFileChange } : {}),
    ...(request.recordFileChange
      ? { recordFileChange: request.recordFileChange }
      : {}),
    ...(request.readTodos ? { readTodos: request.readTodos } : {}),
    ...(request.writeTodos ? { writeTodos: request.writeTodos } : {}),
  };

  // 授权闸门：**只有** `tool.needsApproval` 为真时才询问 broker。
  //
  // 这是唯一的判断点。曾经这里无条件询问 broker，而 `PolicyPermissionBroker`
  // 内部再按 sideEffect 短路——两层各判一次，结果注入裸 broker（不套 Policy）
  // 时只读工具也会被拒。判断只能有一处，其余角色（broker 实现）只负责
  // "怎么裁决"，不负责"要不要裁决"。
  //
  // 对齐 ZCode：`permission/service.ts` 的 `needsApproval` 先取工具元数据，
  // 缺省才回退到 `!isReadOnlyTool`；单一解析后再交给执行侧。
  if (tool.needsApproval) {
    if (tool.prepareFileApproval) {
      try {
        const approvedFile = await tool.prepareFileApproval(args, context);
        context = { ...context, approvedFile };
      } catch (error) {
        request.signal.throwIfAborted();
        return { ok: false, error: { code: "execution_failed", detail: describeError(error), disposition: "error" } };
      }
    }
    request.signal.throwIfAborted();
    const decision = await request.permissions.request(
      {
        requestId: createId("per"),
        sessionId: request.sessionId,
        // turnId 供子代理 broker 填 origin.childTurnId（ZCode `request.turnId`）。
        turnId: request.turnId,
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        sideEffect: tool.sideEffect,
        needsApproval: tool.needsApproval,
        input: context.approvedFile?.detail ?? args,
        reason: tool.description,
      },
      request.signal,
    );

    if (decision === "deny") {
      // 拒绝不是错误状态：它是一次正常的、由用户裁决的结果，必须让模型知道并把话说完。
      // 事件侧仍走 ToolCallError —— ZCode 对权限拒绝同样是 `emitToolCallError`
      // （`call-runner.ts` 的 permission 分支），因为工具从未开始执行。
      return {
        ok: false,
        error: {
          code: "permission_denied",
          detail: MESSAGES.permissionDenied,
          disposition: "error",
        },
      };
    }
  }

  // 即将真正执行：对应 ZCode `ToolCallStarted` 的投递时机 —— handler 动手之前。
  function reportStart(): void {
    try {
      request.onBeforeInvoke?.();
    } catch {
      // Observers cannot abort tool execution.
    }
  }
  if (!tool.requiresReadPath) reportStart();

  try {
    // 中止必须**立刻**结算，不等工具自己返回（ZCode `tool/executor/timeout.ts:161-185`
    // 的 abort race：`rejectOnce` 之后迟到的 handler 结果整体丢弃）。
    //
    // 原因：Bash 被 kill 后子进程仍会以非零退出码 close，工具因此"正常返回"一个
    // `isError` 结果；若等它返回，用户点了停止却看到红色失败，而且工具 hang 住
    // （WebFetch 无 signal、MCP 忽略 signal）时整轮永远收不了口。
    // 迟到的真实结果由下面的 noop catch 吞掉，不产生未处理拒绝。
    const invocation = tool.invoke(args, context);
    // A file mutation already in progress must finish recording its checkpoint
    // before the turn finalizes. Other tools may be waiting on unbounded external IO.
    const result = tool.prepareFileApproval
      ? await invocation
      : await invokeOrAbort(invocation, request.signal);
    request.signal.throwIfAborted();
    // ZCode `serializeOutput`：空输出也给占位文案，避免模型把"静默成功"
    // 误读成工具没有返回任何东西。
    const text =
      result.text.length > 0
        ? result.text
        : "(" + tool.name + " completed with no output)";
    if (result.isError) {
      // 工具**返回了**失败结果：这是一次完成的执行（例如命令非零退出、
      // MCP server 自己标记 isError），不是执行路径异常。照 ZCode
      // `isErrorForToolResult` 的语义，走 ToolCallResult(success:false)。
      return {
        ok: false,
        error: {
          code: "execution_failed",
          detail: text,
          disposition: "result",
        },
      };
    }
    return { ok: true, text: truncateResult(text) };
  } catch (error) {
    if (request.signal.aborted) throw error;
    if (error instanceof ExternalReadDeniedError) {
      return { ok: false, error: { code: "permission_denied", detail: error.message, disposition: "error" } };
    }
    // handler 抛错 = 执行路径异常：照 ZCode `call-runner.ts` 的 catch 分支
    // 发 ToolCallError，而不是伪造一条 success:false 的"结果"。
    return {
      ok: false,
      error: {
        code: "execution_failed",
        detail: describeError(error),
        disposition: "error",
      },
    };
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

class ExternalReadDeniedError extends Error {}

/** 中止时工具结算用的拒绝理由（`isAbort` / `classifyModelError` 认这个 name）。 */
function toolAbortError(): DOMException {
  return new DOMException("Tool cancelled", "AbortError");
}

/**
 * handler 与中止信号的 race（ZCode `waitForGenerateTextOrAbort` 同款本地取消边界）。
 *
 * `signal` 已 abort 时连 handler 都不调用；中止后 handler 的迟到结算被 noop
 * 吞掉——不能让一个没人 await 的 Promise 变成 unhandledRejection。
 */
function invokeOrAbort<T>(
  pending: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) {
    void pending.catch(() => undefined);
    return Promise.reject(toolAbortError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      void pending.catch(() => undefined);
      reject(toolAbortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    void pending.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function truncateResult(text: string): string {
  const originalBytes = Buffer.byteLength(text, "utf8");
  if (originalBytes <= DEFAULT_MAX_RESULT_BYTES) return text;

  // 按字节切片后可能留下半个多字节字符，去掉末尾的替换符。
  const head = Buffer.from(text, "utf8")
    .subarray(0, DEFAULT_MAX_RESULT_BYTES)
    .toString("utf8")
    .replace(/\uFFFD$/, "");
  // 后缀措辞照 ZCode result-serialization 的 truncate 分支。
  return (
    head +
    "\n\n[Tool output truncated by resultBudget: originalBytes=" +
    String(originalBytes) +
    ", maxModelBytes=" +
    String(DEFAULT_MAX_RESULT_BYTES) +
    ", strategy=truncate]"
  );
}
