import type { ContextUsageBreakdownItem } from "@vela/shared";
import type { ChatMessage, ToolSchema } from "./provider.js";

/**
 * 上下文组成的分类纯函数（移植 ZCode
 * `runtime/context-composition/classifier.ts` + shared 的
 * `zcode-protocol-v4/context-composition/contract.ts` 投影）。
 *
 * ZCode 的分类分两层：11 个细类别（恒含 0 值）→ 7 个粗类别投影，
 * 只有一处计算，圆环与明细共用。Vela 按其真实组装形态移植同一骨架：
 * - sections 在 ZCode 里是 context 前缀各段（`system_prompt` /
 *   `tool_prompt` 按 `source === "tools"` 分）。Vela 的系统段是
 *   `buildSystemPrompt` 单段（system_prompt）；工具说明段 Vela 没有
 *   独立 section（工具说明在各工具 description 里，已计入 schemas），
 *   故 `tool_prompt` 细类别恒 0——不虚构来源。
 * - 消息按来源条目分类：无来源标记的走默认口径
 *   （system 角色跳过——已由 sections 计；历史 system 段落入
 *   `meta_user_context` 的 context_prefix）；带来源的
 *   `skills_listing` → skills 类；
 *   其余已知提醒来源 → reminders 细类别（投影到 meta_user_context）；
 *   `compact_summary` → messages；
 *   其余 → messages。
 * - 工具按 `mcp__` 前缀分系统/MCP（`parseMcpToolName` 同口径）。
 *
 * 计量与 ZCode 同口径：chars = `stringifyForEstimation`（JSON）长度，
 * tokens = 中文双权重 / 3。分项只作展示比例，不当 token 账本；
 * 线格式只回传粗类别 chars（与既有 `ContextUsageBreakdownItem` 一致）。
 *
 * Vela 与 ZCode 的结构差异（据实裁剪，不发明）：
 * - ZCode 有 model 动态 sections 与 app/deferred 工具细类别；
 *   Vela 无页面工具与延迟加载工具，对应细类别恒空，投影不产出；
 * - ZCode 的多来源分摊（`apportion` + originEntries）在 Vela 无合并点：
 *   水合保证每条消息单一来源（见 session-turn-input.ts），故不需要分摊。
 */

export type ContextBreakdownSource = ContextUsageBreakdownItem["source"];

/** 细类别（与 ZCode `CONTEXT_COMPOSITION_CATEGORY_IDS` 同序）。 */
export const CONTEXT_COMPOSITION_CATEGORY_IDS = [
  "system_prompt",
  "meta_user_context",
  "skills",
  "tool_prompt",
  "system_tool_schemas",
  "mcp_tool_schemas",
  "app_tool_schemas",
  "deferred_tool_schemas",
  "reminders",
  "compact_summary",
  "messages",
] as const;

export type ContextCompositionCategoryId =
  (typeof CONTEXT_COMPOSITION_CATEGORY_IDS)[number];

/** 细类别 → 粗类别的唯一映射（与 ZCode `USAGE_SOURCE_BY_CATEGORY` 逐项一致）。 */
const USAGE_SOURCE_BY_CATEGORY: Record<
  Exclude<ContextCompositionCategoryId, "deferred_tool_schemas">,
  ContextBreakdownSource
> = {
  system_prompt: "system_prompt",
  meta_user_context: "meta_user_context",
  skills: "skills",
  tool_prompt: "tool_prompt",
  system_tool_schemas: "system_tool_schemas",
  mcp_tool_schemas: "mcp_tool_schemas",
  // 页面工具在改前被算作内置工具；圆环保持原来的归类。
  app_tool_schemas: "system_tool_schemas",
  // 提醒在圆环里属于「其他」。
  reminders: "meta_user_context",
  compact_summary: "messages",
  messages: "messages",
};

export function contextCompositionUsageSource(
  id: ContextCompositionCategoryId,
): ContextBreakdownSource {
  if (id === "deferred_tool_schemas") return "system_tool_schemas";
  return USAGE_SOURCE_BY_CATEGORY[id];
}

/** 粗类别顺序（与 ZCode `CONTEXT_USAGE_SOURCE_ORDER` 一致）。 */
export const CONTEXT_USAGE_SOURCE_ORDER: readonly ContextBreakdownSource[] = [
  "system_prompt",
  "meta_user_context",
  "skills",
  "tool_prompt",
  "system_tool_schemas",
  "mcp_tool_schemas",
  "messages",
];

/** 与 ZCode `estimateTokens` 同口径。 */
export function estimateContextTokens(text: string): number {
  const chineseChars = (text.match(/[一-鿿]/g) || []).length;
  const otherChars = text.length - chineseChars;
  return Math.ceil((chineseChars * 2 + otherChars) / 3);
}

/** 与 ZCode `stringifyForEstimation` 同口径。 */
export function stringifyForEstimation(value: unknown): string {
  try {
    const json = JSON.stringify(value);
    return json ?? String(value);
  } catch {
    return String(value);
  }
}

/** 与 ZCode `parseMcpToolName` 同口径：`mcp__<server>__<tool>`。 */
export function parseMcpToolName(
  name: string,
): { serverName: string; toolName: string } | undefined {
  if (!name.startsWith("mcp__")) return undefined;
  const [, serverName, ...toolParts] = name.split("__");
  if (!serverName || toolParts.length === 0) return undefined;
  return { serverName, toolName: toolParts.join("__") };
}

export interface ContextCompositionInput {
  /** 系统段（Vela `buildSystemPrompt` 产出；ZCode 的 sections 系统部分）。 */
  systemPrompt: string;
  /** 本轮实际发给 provider 的工具（含轮内刷新后的 MCP 表）。 */
  tools: readonly ToolSchema[];
  /** 本轮实际发出的历史消息（压缩后），与 `messageSources` 同索引。 */
  messages: readonly ChatMessage[];
  /**
   * 与 `messages` 同索引的来源标记（ZCode `sourceEntries` 对应物）：
   * 水合时按行来源写入；无标记（undefined）的消息走默认口径。
   */
  messageSources?: readonly (string | undefined)[];
}

interface Accumulator {
  chars: number;
  tokens: number;
}

function sized(content: string): Accumulator {
  return { chars: content.length, tokens: estimateContextTokens(content) };
}

function addTo(
  totals: Map<ContextBreakdownSource, Accumulator>,
  source: ContextBreakdownSource,
  size: Accumulator,
): void {
  const current = totals.get(source) ?? { chars: 0, tokens: 0 };
  current.chars += size.chars;
  current.tokens += size.tokens;
  totals.set(source, current);
}

/** 系统提醒来源 → 细类别（照 ZCode `entryCategory` 的来源分支）。 */
function reminderCategory(
  source: string | undefined,
): ContextCompositionCategoryId | undefined {
  if (source === "context_prefix") return "meta_user_context";
  if (source === "skills_listing") return "skills";
  if (source === "agent_listing") return "reminders";
  return undefined;
}

/**
 * 一次请求 → 11 细类别 → 7 粗类别投影。只返回非 0 粗类别，
 * 按 `CONTEXT_USAGE_SOURCE_ORDER` 排序；chars 取整。
 */
export function classifyContextComposition(
  input: ContextCompositionInput,
): ContextUsageBreakdownItem[] {
  const totals = new Map<ContextBreakdownSource, Accumulator>();
  const add = (
    id: ContextCompositionCategoryId,
    size: Accumulator,
  ): void => addTo(totals, contextCompositionUsageSource(id), size);

  // 系统段（ZCode sections 里 source !== "tools" 的部分）。
  add("system_prompt", sized(input.systemPrompt));

  input.messages.forEach((message, index) => {
    const content = stringifyForEstimation({
      role: message.role,
      content: message.content,
      toolCallId: message.toolCallId,
      toolName: message.toolName,
    });
    const size = sized(content);
    const source = input.messageSources?.[index];
    const reminded = reminderCategory(source);
    if (source === "compact_summary") {
      add("compact_summary", size);
      return;
    }
    if (reminded) {
      add(reminded, size);
      return;
    }
    // 无来源标记：按 messages 计（Vela 的系统段已由 systemPrompt 单独计，
    // 历史里没有 system 角色消息，不会与之重复）。
    add("messages", size);
  });

  for (const tool of input.tools) {
    const content = stringifyForEstimation({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    });
    add(
      parseMcpToolName(tool.name) ? "mcp_tool_schemas" : "system_tool_schemas",
      sized(content),
    );
  }

  return CONTEXT_USAGE_SOURCE_ORDER.flatMap((source) => {
    const total = totals.get(source);
    return total && total.chars > 0
      ? [{ source, chars: Math.trunc(total.chars) }]
      : [];
  });
}
