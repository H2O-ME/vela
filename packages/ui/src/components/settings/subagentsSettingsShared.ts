import type {
  AgentColor,
  AgentPermissionMode,
  AgentSummary,
  SubAgentConfig,
} from "@vela/shared";

/**
 * 子智能体设置页的共用类型与纯函数。
 *
 * 从 `SubagentsSettingsSection.tsx` 抽出（那里触到 600 行上限）：
 * 表单草稿与"这个 agent 能做什么"的判断都只依赖 `AgentSummary`，
 * 与 React 无关，单独成文件后列表与表单都能复用同一份规则。
 */

export interface AgentFormDraft {
  name: string;
  description: string;
  systemPrompt: string;
  color: AgentColor | "";
  permissionMode: AgentPermissionMode | "";
  maxTurns: string;
  toolsMode: "all" | "custom";
  toolsText: string;
  disallowedToolsText: string;
  injectAgentsMd: boolean;
}

export const COLOR_OPTIONS: AgentColor[] = [
  "red",
  "blue",
  "green",
  "yellow",
  "purple",
  "orange",
  "pink",
  "cyan",
];

export const PERMISSION_MODE_OPTIONS: AgentPermissionMode[] = [
  "default",
  "acceptEdits",
  "auto",
  "dontAsk",
  "bypassPermissions",
  "plan",
];

/** 内置两项的身份色（ZCode `createBuiltInAgents`：general-purpose 蓝、Explore 青）。 */
export const BUILT_IN_COLORS: Record<string, AgentColor> = {
  "general-purpose": "blue",
  Explore: "cyan",
};

export const COLOR_CLASS: Record<AgentColor, string> = {
  red: "bg-red-500",
  blue: "bg-blue-500",
  green: "bg-emerald-500",
  yellow: "bg-amber-500",
  purple: "bg-violet-500",
  orange: "bg-orange-500",
  pink: "bg-pink-500",
  cyan: "bg-cyan-500",
};

export function emptyDraft(): AgentFormDraft {
  return {
    name: "",
    description: "",
    systemPrompt: "",
    color: "",
    permissionMode: "",
    maxTurns: "",
    toolsMode: "all",
    toolsText: "",
    disallowedToolsText: "",
    injectAgentsMd: false,
  };
}

export function draftFromAgent(agent: AgentSummary): AgentFormDraft {
  const allowsAll = !agent.tools || agent.tools.includes("*");
  return {
    name: agent.name,
    description: agent.description,
    systemPrompt: agent.systemPrompt,
    color: agent.color ?? "",
    permissionMode: agent.permissionMode ?? "",
    maxTurns: agent.maxTurns !== undefined ? String(agent.maxTurns) : "",
    toolsMode: allowsAll ? "all" : "custom",
    toolsText: allowsAll ? "" : (agent.tools ?? []).join(", "),
    disallowedToolsText: (agent.disallowedTools ?? []).join(", "),
    injectAgentsMd: agent.injectAgentsMd === true,
  };
}

function parseList(value: string): string[] {
  return value
    .split(/[,\s]+/u)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function draftToConfig(draft: AgentFormDraft): SubAgentConfig {
  const maxTurns = Number(draft.maxTurns);
  const tools = draft.toolsMode === "all" ? ["*"] : parseList(draft.toolsText);
  const disallowedTools = parseList(draft.disallowedToolsText);
  return {
    name: draft.name.trim(),
    description: draft.description.trim(),
    systemPrompt: draft.systemPrompt.trim(),
    ...(draft.color ? { color: draft.color } : {}),
    ...(draft.permissionMode ? { permissionMode: draft.permissionMode } : {}),
    ...(Number.isInteger(maxTurns) && maxTurns > 0 ? { maxTurns } : {}),
    tools,
    ...(disallowedTools.length > 0 ? { disallowedTools } : {}),
    ...(draft.injectAgentsMd ? { injectAgentsMd: true } : {}),
  };
}

/** 是否可在设置页编辑（ZCode `isEditableUserAgent`）。 */
export function isEditableUserAgent(agent: AgentSummary): boolean {
  return (
    (agent.scope === "user" || agent.scope === "workspace") &&
    agent.source === "user" &&
    agent.readOnly !== true
  );
}

/**
 * 启停只对用户级生效（ZCode `supportsEnabledToggle`）。
 *
 * 服务端 `attachAgentEnabledState` 对非 user scope 恒返回 enabled=true，
 * 因此工作区级 profile 显示开关只会"点了静默回弹"。
 */
export function supportsEnabledToggle(agent: AgentSummary): boolean {
  return isEditableUserAgent(agent) && agent.scope === "user";
}

/** 内置项支持行内模型覆盖（ZCode `supportsModelOverride` 的 Vela 子集）。 */
export function supportsModelOverride(agent: AgentSummary): boolean {
  return (
    agent.scope === "built-in" &&
    (agent.name === "general-purpose" || agent.name === "Explore")
  );
}

/** 通配符 `*` 表示全部工具，不能按数组长度显示成 1 个工具。 */
export function allowsAllTools(tools: readonly string[] | undefined): boolean {
  return !tools || tools.length === 0 || tools.some((tool) => tool.trim() === "*");
}

/** `providerId/modelId` → ModelSelection（服务端只收对象形状）。 */
export function parseModelValue(
  value: string,
): { providerId: string; modelId: string } | undefined {
  const separator = value.indexOf("/");
  if (separator < 1) return undefined;
  const providerId = value.slice(0, separator).trim();
  const modelId = value.slice(separator + 1).trim();
  if (!providerId || !modelId) return undefined;
  return { providerId, modelId };
}
