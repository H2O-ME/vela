/**
 * Agent 工具的输入/输出契约与结果文本格式（照 ZCode `contracts/src/tools/agent.ts` +
 * `core/src/subagent/completion-notification.ts` 原文）。
 *
 * 纯数据 + 纯格式化函数，无 IO，放 browser-safe 的 @vela/shared：agent-core 的工具层、
 * services 的 runner、UI 都读同一份契约。
 *
 * ZCode 当前默认 `alwaysBackground: true`：Agent 调用立即返回 `async_launched`，
 * 子代理完成后经 `<task-notification>` 在后续回合通知父模型。Vela 照此实现。
 */

/** 内建 agent 类型（ZCode `AgentType`）。 */
export const AGENT_TYPE = {
  GeneralPurpose: "general-purpose",
  Explore: "Explore",
} as const;

/** 工具名与兼容别名（ZCode Agent / Task）。 */
export const AGENT_TOOL_NAME = "Agent";
export const TASK_TOOL_NAME = "Task";
export const isSubagentDispatchToolName = (name: string): boolean =>
  name === AGENT_TOOL_NAME || name === TASK_TOOL_NAME;

/** Agent 工具输入（ZCode `AgentInputSchema`，alwaysBackground 下无 run_in_background 字段）。 */
export interface AgentToolInput {
  description: string;
  prompt: string;
  subagent_type?: string;
}

/** 暴露给模型的 JSON Schema（逐字照 ZCode `AgentInputJsonSchema` 的字段与描述）。 */
export const AGENT_TOOL_INPUT_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  properties: {
    description: {
      description: "A short (3-5 word) description of the task",
      type: "string",
    },
    prompt: { description: "The task for the agent to perform", type: "string" },
    subagent_type: {
      description: "The type of specialized agent to use for this task",
      type: "string",
    },
  },
  required: ["description", "prompt"],
  additionalProperties: false,
} as const;

/** 后台启动回执（ZCode `AgentBackgroundedOutput`）。 */
export interface AgentBackgroundedOutput {
  status: "async_launched";
  isAsync: true;
  agentId: string;
  agentType: string;
  description: string;
  prompt: string;
  childSessionId: string;
  backgroundTaskId: string;
  outputFile: string;
  canReadOutputFile: boolean;
}

/** 任务完成通知的 XML（ZCode `formatLocalAgentTaskNotification` 原文结构）。
 *
 * Vela 无 SendMessage 续接（偏离 #22），原文「resume it / may notify more
 * than once」在 Vela 不成立，改为据实措辞避免模型按不存在的能力行动
 * （审计：note 文案残留）。
 */
export const LOCAL_AGENT_NOTIFICATION_NOTE =
  "A task-notification fires when this agent stops with no live background children of its own. This task-id will not notify again.";

export interface FormatTaskNotificationInput {
  taskId: string;
  toolUseId: string;
  status: "completed" | "failed" | "killed";
  description: string;
  /** summary 里失败原因 / 停止者措辞，由调用方按 status 生成（ZCode formatLocalAgentOutcome）。 */
  summary: string;
  outputFile?: string;
  result?: string;
}

/** 只转义 XML 三字符（ZCode `escapeXmlText`：& < >，引号原样）。 */
function escapeXmlText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * 构造给模型看的 `<task-notification>` 文本（ZCode local_agent 分支逐字段对齐）。
 * 固定顺序：task-id / tool-use-id / output-file / status / summary / note / result。
 */
export function formatLocalAgentTaskNotification(
  input: FormatTaskNotificationInput,
): string {
  const lines = ["<task-notification>", `<task-id>${escapeXmlText(input.taskId)}</task-id>`];
  if (input.toolUseId) {
    lines.push(`<tool-use-id>${escapeXmlText(input.toolUseId)}</tool-use-id>`);
  }
  if (input.outputFile) {
    lines.push(`<output-file>${escapeXmlText(input.outputFile)}</output-file>`);
  }
  lines.push(`<status>${escapeXmlText(input.status)}</status>`);
  lines.push(`<summary>${escapeXmlText(input.summary)}</summary>`);
  lines.push(`<note>${LOCAL_AGENT_NOTIFICATION_NOTE}</note>`);
  if (input.result !== undefined) {
    lines.push(`<result>${escapeXmlText(input.result)}</result>`);
  }
  lines.push("</task-notification>");
  return lines.join("\n");
}

/** 后台命令只通知结果，不把终端输出注入模型上下文。 */
export function formatLocalBashTaskNotification(input: Pick<FormatTaskNotificationInput, "taskId" | "toolUseId" | "status" | "summary">): string {
  return [
    "<task-notification>",
    `<task-id>${escapeXmlText(input.taskId)}</task-id>`,
    `<tool-use-id>${escapeXmlText(input.toolUseId)}</tool-use-id>`,
    `<status>${input.status}</status>`,
    `<summary>${escapeXmlText(input.summary)}</summary>`,
    "</task-notification>",
  ].join("\n");
}

/** summary 措辞（ZCode `formatLocalAgentOutcome`）。 */
export function formatLocalAgentOutcome(input: {
  status: "completed" | "failed" | "killed";
  error?: string;
  stoppedBy?: "user" | "model";
}): string {
  if (input.status === "completed") return "finished";
  if (input.status === "failed") return `failed: ${input.error?.trim() || "Unknown error"}`;
  if (input.stoppedBy === "model") return "was stopped by Vela";
  if (input.stoppedBy === "user") return "was stopped by user";
  return "was stopped";
}

/** 后台启动回执给模型看的文本（ZCode `formatAgentOutputForModel` 的 async_launched 分支精简）。 */
export function formatAgentLaunchedForModel(output: AgentBackgroundedOutput): string {
  return [
    "(This tool result is internal metadata — never quote or paste any part of it, including the agentId below, into a user-facing reply.)",
    `Agent launched in background: ${output.description}`,
    `agentId: ${output.agentId}`,
    `childSessionId: ${output.childSessionId}`,
    `outputFile: ${output.outputFile}`,
    "You will be notified with its final result when it settles. Do NOT fabricate or predict a pending agent's result.",
  ].join("\n");
}
