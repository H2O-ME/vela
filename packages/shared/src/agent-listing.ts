import type {
  AgentListingDeltaPayload,
  WireConversationRow,
} from "./domain/row.js";

/**
 * Agent 类型清单公告的纯函数层。
 *
 * 逐字对齐 ZCode `core/src/subagent/listing.ts`：
 * - `collectAgentListingAttachment`：从历史里回放已公告的类型，算出本轮增量；
 * - `formatAgentListingDelta`：标题 + 列表 + 并发提示的拼装顺序与文案。
 *
 * 与 ZCode 的映射关系：
 * - ZCode 把公告写进隐藏 user 消息的 attachment，`metadata.agentListingDelta`
 *   存结构化增量，冷恢复时逐字重放原文；
 * - Vela 没有隐藏消息，用 `systemReminder` 行承载（与技能清单同一机制）：
 *   `text` 存未包装原文，`agentListingDelta` 存同一份结构化增量。
 *
 * 增量语义（ZCode 原注释）：**只公告新增；删除不通知模型**
 * （删除只在有 `removedTypes` 时附一句环境说明）。首次公告带并发提示。
 */

/** 标题与提示文案（ZCode `listing.ts:6-12`，逐字）。 */
export const AGENT_LISTING_INITIAL_HEADING =
  "Available agent types for the Agent tool:";
export const AGENT_LISTING_ADDED_HEADING =
  "New agent types are now available for the Agent tool:";
export const AGENT_LISTING_REMOVED_HEADING =
  "The following agent types are no longer available:";
export const AGENT_LISTING_AMBIENT_CONTEXT_NOTE =
  "This is ambient context — do not narrate it to the user unless they ask or it is directly relevant to their request.";
export const AGENT_LISTING_CONCURRENCY_NOTE =
  "When you launch multiple agents for independent work, send them in a single message with multiple tool uses so they run concurrently.";

/** 枚举出一行 agent 类型的渲染文案（ZCode `formatAgentProfileForPrompt`）。 */
export interface AgentListingProfile {
  name: string;
  description: string;
  /** `["*"]` 或显式工具名单（ZCode `AgentProfile.tools`）。 */
  tools: readonly string[];
}

/**
 * 单行渲染（ZCode `formatAgentProfileForPrompt` 的 `- name: description (Tools: ...)`
 * 形状；ZCode 还有 Explore 专用工具描述分支，Vela 的 profile 清单本身就是
 * 允许名单，因此统一按 `tools.join(", ")` 渲染）。
 */
export function formatAgentListingLine(profile: AgentListingProfile): string {
  const toolText = profile.tools.join(", ");
  return `- ${profile.name}: ${profile.description}${toolText ? ` (Tools: ${toolText})` : ""}`;
}

/** 从历史行回放已公告的类型名（ZCode `collectAgentListingAttachment` 的遍历段）。 */
export function collectAnnouncedAgentTypes(
  rows: readonly WireConversationRow[],
): Set<string> {
  const announced = new Set<string>();
  for (const row of rows) {
    if (row.kind !== "systemReminder") continue;
    if (row.source !== "agent_listing") continue;
    // 没有 delta 的旧记录不计入：升级后补一次完整列表（ZCode 同注释）。
    const delta = row.agentListingDelta;
    if (!delta) continue;
    for (const name of delta.addedTypes) announced.add(name);
    for (const name of delta.removedTypes) announced.delete(name);
  }
  return announced;
}

export interface AgentListingAnnouncement {
  text: string;
  agentListingDelta: AgentListingDeltaPayload;
}

/**
 * 收集本轮要追加的 agent 清单公告（ZCode `collectAgentListingAttachment`）。
 *
 * 返回 `undefined` 表示不追加：没有 `Agent` 工具、或类型集合与已公告的一致。
 * 注意 ZCode 在**删除**时也会产出一条公告（只含 removedTypes + 环境说明），
 * 因为模型需要知道某个类型不再可用。
 */
export function collectAgentListing(input: {
  rows: readonly WireConversationRow[];
  profiles: readonly AgentListingProfile[];
  /** 本轮工具表里是否注册了 `Agent` 工具（ZCode 同判据）。 */
  hasAgentTool: boolean;
}): AgentListingAnnouncement | undefined {
  if (!input.hasAgentTool) return undefined;
  const announced = collectAnnouncedAgentTypes(input.rows);
  const current = new Set(input.profiles.map((profile) => profile.name));
  const added = input.profiles
    .filter((profile) => !announced.has(profile.name))
    .sort((left, right) => left.name.localeCompare(right.name));
  const removedTypes: string[] = [];
  for (const name of announced) {
    if (!current.has(name)) removedTypes.push(name);
  }
  if (added.length === 0 && removedTypes.length === 0) return undefined;
  removedTypes.sort();
  const delta: AgentListingDeltaPayload = {
    addedTypes: added.map((profile) => profile.name),
    addedLines: added.map((profile) => formatAgentListingLine(profile)),
    removedTypes,
    // 从未公告过任何类型 = 首次公告（ZCode `announced.size === 0`）。
    isInitial: announced.size === 0,
    showConcurrencyNote: true,
  };
  return { text: formatAgentListingDelta(delta), agentListingDelta: delta };
}

/** 拼装公告正文（ZCode `formatAgentListingDelta`，含段落顺序与空行）。 */
export function formatAgentListingDelta(
  delta: AgentListingDeltaPayload,
): string {
  const sections: string[] = [];
  if (delta.addedLines.length > 0) {
    sections.push(
      `${delta.isInitial ? AGENT_LISTING_INITIAL_HEADING : AGENT_LISTING_ADDED_HEADING}\n${delta.addedLines.join("\n")}`,
    );
  }
  if (delta.removedTypes.length > 0) {
    sections.push(
      `${AGENT_LISTING_REMOVED_HEADING}\n${delta.removedTypes.map((name) => `- ${name}`).join("\n")}`,
      AGENT_LISTING_AMBIENT_CONTEXT_NOTE,
    );
  }
  if (delta.isInitial && delta.showConcurrencyNote)
    sections.push(AGENT_LISTING_CONCURRENCY_NOTE);
  return sections.join("\n\n");
}
