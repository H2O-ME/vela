import {
  AGENT_TOOL_INPUT_SCHEMA,
  AGENT_TOOL_NAME,
  TASK_TOOL_NAME,
  formatAgentLaunchedForModel,
  type AgentToolInput,
  type SubagentPort,
} from "@vela/shared";
import type { AgentTool, ToolContext, ToolResult } from "../tool.js";
import { parseArgs, requireString } from "./input.js";

/**
 * `Agent` / `Task` 工具：在父会话里派一个后台子代理。
 *
 * 逐条照 ZCode `core/src/tool/handlers/agent.ts` 移植（description 与输出文案原文）：
 * - ZCode 当前默认 `alwaysBackground: true`：调用立即返回 `async_launched`，
 *   子代理完成后经 `<task-notification>` 在后续回合通知父模型，不暴露 run_in_background。
 * - `Agent`（主名）与 `Task`（Claude Code 兼容别名）共用同一 handler 与 schema。
 * - 工具本身免审批（ZCode needsApproval:false）：子代理内部的工具调用由 child runtime
 *   自己按会话权限裁决，权限请求代理到父会话但保留 child 来源。
 *
 * runner 侧（ZCode 对齐后）：子代理是**真实 child session**（`subagent_child`，
 * auxiliary，不进侧栏列表），由 services 的 SubagentService 走 SessionRuntime
 * 执行整轮，落 output 文件，完成通知以 `backgroundResult` 轮注入父会话。
 * `permissionMode`/`parentToolNames` 只是工具层可见的提示值——runner 以
 * **父会话行的实际值**为准（工具层没有会话仓储）。不接 SendMessage 续接
 * （AGENTS.md 记偏离）。
 */

/** ZCode `buildAgentProviderDescription` 原文（alwaysBackground=true、无 workflow 路由行）。 */
const AGENT_PROVIDER_DESCRIPTION = [
  "Launch a new agent to handle complex, multi-step tasks. Each agent type has specific capabilities and tools available to it.",
  "",
  "Available agent types are listed in <system-reminder> messages in the conversation.",
  "",
  "When using the Agent tool, specify a subagent_type parameter to select which agent type to use. If omitted, the general-purpose agent is used.",
  "",
  "## When to use",
  "",
  "Reach for this when the task matches an available agent type, when you have independent work to run in parallel, or when answering would mean reading across several files — delegate it and you keep the conclusion, not the file dumps. For a single-fact lookup where you already know the file, symbol, or value, search directly. Once you've delegated a search, don't also run it yourself — wait for the result.",
  "",
  "- The agent's final report is not shown to the user — relay what matters.",
  "- Use SendMessage with the agent's ID to continue a previously spawned agent with its context intact; a new Agent call starts fresh.",
  "- Each agent type's model, reasoning effort, and tools come from its definition (`.zcode/agents/*.md` frontmatter).",
  "- Subagents run in the background; you'll be notified when one completes. Never fabricate or predict a pending agent's results — the notification is never something you write yourself; if the user asks before it arrives, say it's still running.",
].join("\n");

/** 解析入参（ZCode `AgentInputSchema.parse` 的等价：description/prompt 必填，subagent_type 可选）。 */
function parseAgentInput(args: unknown): AgentToolInput {
  const input = parseArgs(args);
  const description = requireString(input, "description");
  const prompt = requireString(input, "prompt");
  const subagentType =
    typeof input.subagent_type === "string" && input.subagent_type.trim()
      ? input.subagent_type.trim()
      : undefined;
  return { description, prompt, ...(subagentType ? { subagent_type: subagentType } : {}) };
}

function createHandler(port: SubagentPort, name: string) {
  return async (args: unknown, context: ToolContext): Promise<ToolResult> => {
    const input = parseAgentInput(args);
    const agentType = input.subagent_type ?? "general-purpose";

    const identity = await port.start(
      {
        parentSessionId: context.sessionId,
        parentToolCallId: context.toolCallId,
        agentType,
        description: input.description,
        prompt: input.prompt,
        workingDirectory: context.rootPath,
        parentToolNames: [],
        permissionMode: "build",
      },
      { signal: context.signal },
    );

    // ZCode `formatAgentOutputForModel` 的 async_launched 分支：只给模型看的内部元数据。
    const text = formatAgentLaunchedForModel({
      status: "async_launched",
      isAsync: true,
      agentId: identity.agentId,
      agentType,
      description: input.description,
      prompt: input.prompt,
      childSessionId: identity.childSessionId,
      backgroundTaskId: identity.agentId,
      outputFile: identity.outputFile,
      canReadOutputFile: false,
    });
    return { text };
  };
}

/**
 * 工厂：与 `createSkillTool(port)` 同构，port 由 Host 注入。
 * 返回两个工具（Agent 与 Task 别名），都不进 defaultTools。
 */
export function createAgentTools(port: SubagentPort): AgentTool[] {
  const handler = createHandler(port, AGENT_TOOL_NAME);
  const base = {
    description: AGENT_PROVIDER_DESCRIPTION,
    inputSchema: AGENT_TOOL_INPUT_SCHEMA as unknown as Record<string, unknown>,
    sideEffect: "execute" as const,
    needsApproval: false,
    concurrentSafe: true,
  };
  return [
    { name: AGENT_TOOL_NAME, ...base, invoke: handler },
    { name: TASK_TOOL_NAME, ...base, invoke: handler },
  ];
}
