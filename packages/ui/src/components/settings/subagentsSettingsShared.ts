import type {
  AgentColor,
  AgentPermissionMode,
  AgentSummary,
  ModelSelection,
  ProviderView,
  SubAgentConfig,
} from "@vela/shared";
import { FACE_COLORS } from "../workflow/WorkflowAgentFace.js";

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
  /** `providerId/modelId`；空串 = 继承主对话模型（ZCode `INHERIT_MODEL_VALUE`）。 */
  model: string;
  /** 推理档位（照 ZCode `ModelSelection.options.reasoningLevel`）；空串 = 未选择。 */
  thoughtLevel: string;
  permissionMode: AgentPermissionMode | "";
  maxTurns: string;
  toolsMode: "all" | "custom";
  toolsText: string;
  disallowedToolsText: string;
  injectAgentsMd: boolean;
}

/**
 * 颜色选择器顺序（照 ZCode `subagentColors.ts` 的 `SUBAGENT_COLORS`）。
 *
 * 顺序决定选择器里每格的位置，色值与 workflow 头像共用色阶——选择器、头像
 * 与名称不能各自维护一套颜色，否则同一个 agent 会显示两种色。
 */
export const COLOR_OPTIONS: AgentColor[] = [
  "yellow",
  "red",
  "orange",
  "green",
  "cyan",
  "blue",
  "purple",
  "pink",
];

/** 身份色 → 头像机身色（照 ZCode `SUBAGENT_WORKFLOW_COLOR` 的同一组映射）。 */
export const SUBAGENT_WORKFLOW_COLOR: Record<AgentColor, string> = {
  yellow: FACE_COLORS[1],
  red: FACE_COLORS[8],
  orange: FACE_COLORS[5],
  green: FACE_COLORS[7],
  cyan: FACE_COLORS[0],
  blue: FACE_COLORS[4],
  purple: FACE_COLORS[3],
  pink: FACE_COLORS[6],
};

/**
 * 表单里的工具多选清单（照 ZCode `TOOL_OPTIONS`）。
 *
 * 只列 Vela 实际存在的工具；ZCode 另有 WebSearch，Vela 未实现，不放进来。
 */
export const TOOL_OPTIONS = [
  "Read",
  "Grep",
  "Glob",
  "Bash",
  "Edit",
  "Write",
  "WebFetch",
  "TodoWrite",
  "Skill",
  "Agent",
] as const;

export const TOOL_OPTION_SET = new Set<string>(TOOL_OPTIONS);

/** 有副作用的工具在选择器里打一个红点（ZCode `RISKY_TOOLS`）。 */
export const RISKY_TOOLS = new Set<string>(["Bash", "Edit", "Write"]);

export const PERMISSION_MODE_OPTIONS: AgentPermissionMode[] = [
  "default",
  "acceptEdits",
  "auto",
  "dontAsk",
  "bypassPermissions",
  "plan",
];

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

/** 头像机身色：配置色优先，没有配置时按名字散列（ZCode 同回落）。 */
export function agentFaceColor(agent: AgentSummary): string | undefined {
  return agent.color ? SUBAGENT_WORKFLOW_COLOR[agent.color] : undefined;
}

export function emptyDraft(): AgentFormDraft {
  return {
    name: "",
    description: "",
    systemPrompt: "",
    color: "",
    model: "",
    thoughtLevel: "",
    permissionMode: "",
    maxTurns: "",
    toolsMode: "all",
    toolsText: "",
    disallowedToolsText: "",
    // ZCode `SubagentsSection` 的新建草稿默认注入 AGENTS.md；Vela 原先默认
    // false，导致新建的子智能体 silently 少一份上下文，这里照 ZCode 对齐。
    injectAgentsMd: true,
  };
}

export function draftFromAgent(agent: AgentSummary): AgentFormDraft {
  const allowsAll = !agent.tools || agent.tools.includes("*");
  return {
    name: agent.name,
    description: agent.description,
    systemPrompt: agent.systemPrompt,
    color: agent.color ?? "",
    model: agent.modelSelection
      ? `${agent.modelSelection.providerId}/${agent.modelSelection.modelId}`
      : "",
    // 照 ZCode：表单里的档位从 ModelSelection.options.reasoningLevel 还原。
    thoughtLevel: agent.modelSelection?.options?.reasoningLevel ?? "",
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
  // ZCode 保存「全部工具」时写 `tools: undefined`（不落 frontmatter 键），
  // Vela 原先写 `["*"]`：展示层等价，但 Markdown 内容不同。照 ZCode 对齐。
  const tools = draft.toolsMode === "all" ? undefined : parseList(draft.toolsText);
  const disallowedTools = parseList(draft.disallowedToolsText);
  return {
    name: draft.name.trim(),
    description: draft.description.trim(),
    systemPrompt: draft.systemPrompt.trim(),
    ...(draft.color ? { color: draft.color } : {}),
    ...(draft.model.trim() ? { model: draft.model.trim() } : {}),
    // 照 ZCode `serializeSubagentMarkdown`：写独立的 thoughtLevel frontmatter 键。
    ...(draft.thoughtLevel.trim() ? { thoughtLevel: draft.thoughtLevel.trim() } : {}),
    ...(draft.permissionMode ? { permissionMode: draft.permissionMode } : {}),
    ...(Number.isInteger(maxTurns) && maxTurns > 0 ? { maxTurns } : {}),
    ...(tools ? { tools } : {}),
    ...(disallowedTools.length > 0 ? { disallowedTools } : {}),
    ...(draft.injectAgentsMd ? { injectAgentsMd: true } : {}),
  };
}

/**
 * 模型下拉的按供应商分组候选（照 ZCode `buildRegistryModelSelectGroups`）。
 * Vela 没有 Start Plan / API 接入徽标与品牌 logo，只做 `<optgroup>` 分组这一层；
 * 组件自身仍需把失效的覆盖值补进选项（ZCode `ModelConfigSelect` 同职责）。
 */
export interface ModelOptionGroup {
  provider: string;
  options: Array<{ value: string; label: string }>;
}

export function modelOptionGroups(
  providers: readonly ProviderView[],
): ModelOptionGroup[] {
  const groups: ModelOptionGroup[] = [];
  for (const provider of providers) {
    if (!provider.enabled) continue;
    const options: ModelOptionGroup["options"] = [];
    for (const model of provider.models) {
      if (!model.enabled) continue;
      options.push({
        value: `${provider.id}/${model.id}`,
        label: model.name,
      });
    }
    if (options.length > 0) groups.push({ provider: provider.name, options });
  }
  return groups;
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

/**
 * 照 ZCode `toSubagentModelSelection`：把模型字符串与档位合成 ModelSelection，
 * 档位非空时写进 `options.reasoningLevel`。用于表单保存与行内覆盖写盘。
 */
export function toModelSelection(
  model: string | undefined,
  thoughtLevel?: string,
): ModelSelection | undefined {
  const parsed = parseModelValue(model?.trim() ?? "");
  if (!parsed) return undefined;
  const level = thoughtLevel?.trim();
  return level ? { ...parsed, options: { reasoningLevel: level } } : parsed;
}
