import { SquareIcon, XIcon } from "lucide-react";
import type { AgentColor, ConversationRowOf } from "@vela/shared";
import { cn } from "../lib/cn.js";
import { t } from "../i18n/messages.js";
import {
  WorkflowAgentFace,
  agentColor,
  faceStateForToolStatus,
} from "./workflow/WorkflowAgentFace.js";
import type { FaceState } from "./workflow/workflowFaceMotion.js";
import {
  COLOR_OPTIONS,
  SUBAGENT_WORKFLOW_COLOR,
} from "./settings/subagentsSettingsShared.js";
import type { OpenSubagentSideTabRequest } from "../lib/sidePaneTabs.js";
import { useToolPresentationCapabilities } from "./workflow/toolPresentationCapabilities.js";
import { type ToolRow } from "./toolRowShared.js";

/**
 * Agent/Task 工具行（照 ZCode `ToolCallBlocks/renderers/agent.tsx` 逐条对齐）。
 *
 * 产品边界同 ZCode：父对话里只保留**单行摘要**，不提供展开入口——完整 child
 * timeline 从右侧面板查看。因此这一行没有 `usePersistedToolOpen`，也不放来源
 * badge（agent.tsx 把 sourceLabel 设为 undefined，避免与身份名重复）。
 *
 * 可见呈现照 ZCode：
 * - 身份名走 `getAgentKindLabel` 回退链（subagentRow → output → input），身份
 *   未就绪时保持中性色 + "子智能体"，不按翻译文案散列（否则中文占位名会命中
 *   红色，被误读为异常）；
 * - 身份色优先级 `agentColor(name)` → 工具入参/输出里的 `color` → 名字散列；
 * - 摘要走 `getAgentPrimaryText` 回退链（nickname → title → description →
 *   subagent_type → output 文案 → fallback），并排除实现名本身；
 * - 头像/运行态**只由父工具行 status 决定**（ZCode `agent.tsx` 的父块边界注释）：
 *   subagent 镜像行的 status 只用于右侧面板与活动胶囊，不能反向续住父块运行态；
 * - 失败时状态词带可复制的错误详情（ZCode `statusTooltip`）；
 * - 整行是"在右侧打开"入口，带 `data-row-id`（ZCode 的选择/导航锚点）。
 *
 * 偏离 ZCode：Vela 协议没有 `raw._meta.zcode` 与 `inputPreviewComplete`，因此
 * nickname 的 raw 来源、流式首帧门控无法逐字移植；Vela 只有 ToolRow 而没有
 * `childToolCalls` 子树，运行态拿不到"最新子工具活动摘要"（ZCode v4 的
 * `toolCallRowAdapter` 也传空数组，该项在 v4 本身不可达）。
 */

type AgentFaceStatus = "pending" | "running" | "done" | "failed" | "stopped";

/** Vela 工具状态 → ZCode faceStatus（pending/running/done/failed/stopped）。 */
function agentFaceStatus(row: ToolRow): AgentFaceStatus {
  if (row.status === "inputStreaming" || row.status === "pendingApproval") return "pending";
  if (row.status === "running") return "running";
  if (row.status === "success") return "done";
  if (row.status === "error") return "failed";
  return "stopped";
}

/** 照 ZCode `faceState`：running→scanning、done→content、failed→sad，其余 waiting。 */
function faceStateForAgentStatus(status: AgentFaceStatus): FaceState {
  return status === "running"
    ? "scanning"
    : status === "done"
      ? "content"
      : status === "failed"
        ? "sad"
        : "waiting";
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function readString(
  record: Record<string, unknown> | undefined,
  key: string,
): string | undefined {
  const value = record?.[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function inputRecord(row: ToolRow): Record<string, unknown> | undefined {
  return asRecord(row.input);
}

/** Vela 的 output 是 `{ text }`，尝试把 JSON 文本解析成记录以兼容结构化结果。 */
function outputRecord(row: ToolRow): Record<string, unknown> | undefined {
  const text = row.output?.text;
  if (!text) return undefined;
  try {
    return asRecord(JSON.parse(text));
  } catch {
    return undefined;
  }
}

/** 照 ZCode `readAgentNameFromRecord`：按 agentType/subagentType/name/nickname 顺序取。 */
function readAgentNameFromRecord(
  record: Record<string, unknown> | undefined,
): string | undefined {
  for (const key of [
    "agentType",
    "subagentType",
    "name",
    "nickname",
    "agent_type",
    "subagent_type",
  ]) {
    const value = readString(record, key);
    if (value) return value;
  }
  return undefined;
}

/** 照 ZCode `getAgentColor`：只接受九色板内的显式颜色。 */
function readAgentColorFromRecord(
  record: Record<string, unknown> | undefined,
): AgentColor | undefined {
  for (const key of ["color", "agentColor", "agent_color"]) {
    const value = readString(record, key);
    if (value) {
      const match = COLOR_OPTIONS.find((option) => option === value);
      if (match) return match;
    }
  }
  return undefined;
}

/**
 * 照 ZCode `getAgentKindLabel` 的回退顺序：
 * subagentRow（权威）→ output → input；全落空时返回 undefined，让行保持中性态。
 * Vela 没有 raw/_meta 与 inputPreviewComplete，输入定稿以 `row.input` 存在为准。
 */
function agentKindLabel(
  row: ToolRow,
  subagentRow: ConversationRowOf<"subagent"> | undefined,
): string | undefined {
  const authoritative = subagentRow?.subagentType?.trim();
  if (authoritative) return authoritative;
  const fromOutput = readAgentNameFromRecord(outputRecord(row));
  if (fromOutput) return fromOutput;
  if (row.input === undefined) return undefined;
  return readAgentNameFromRecord(inputRecord(row));
}

/** 照 ZCode `AgentNameText`：连字符换空格 + 每个单词首字母大写。 */
function agentNameText(name: string): string {
  return name.replace(/-/g, " ").replace(/\b\p{L}/gu, (letter) => letter.toUpperCase());
}

const IMPLEMENTATION_TITLES = new Set(["agent", "task", "spawn_agent"]);

/** 照 ZCode `isImplementationToolTitle`：不要把工具实现名当任务摘要。 */
function isImplementationToolTitle(title: string): boolean {
  return IMPLEMENTATION_TITLES.has(title.trim().toLowerCase());
}

/** 照 ZCode `getAgentPrimaryText` 的回退链。 */
function primaryText(row: ToolRow): string {
  const input = inputRecord(row);
  const output = outputRecord(row);
  const nickname = readString(input, "nickname") ?? readString(output, "nickname");
  if (nickname) return nickname;
  const title = readString(input, "title");
  if (title && !isImplementationToolTitle(title)) return title;
  const description =
    readString(input, "description") ??
    readString(output, "description") ??
    readString(output, "summary") ??
    readString(output, "message");
  if (description) return description;
  const type = readString(input, "subagent_type") ?? readString(input, "agent_type");
  if (type) return agentNameText(type);
  const outName = readAgentNameFromRecord(output);
  if (outName) return agentNameText(outName);
  return t("chat.toolCall.agent.fallback");
}

function statusText(row: ToolRow, status: AgentFaceStatus): string {
  switch (status) {
    case "pending":
      return row.status === "pendingApproval"
        ? t("chat.toolCall.status.pendingApproval")
        : t("chat.toolCall.status.inputStreaming");
    case "running":
      return t("chat.toolCall.status.running");
    case "done":
      return t("chat.toolCall.status.success");
    case "failed":
      return t("chat.toolCall.status.error");
    case "stopped":
      return t("chat.toolCall.status.cancelled");
  }
}

export function SubagentToolCallRow({
  row,
  onOpenChildSession,
  subagentRow,
}: {
  row: ToolRow;
  onOpenChildSession?: (request: OpenSubagentSideTabRequest) => void;
  /** 配对的 subagent 行（ZCode `ConversationAgentToolCallRow` 的 item.subagentRow）。 */
  subagentRow?: ConversationRowOf<"subagent">;
}) {
  const fallbackLabel = t("chat.toolCall.agent.fallback");
  const identity = agentKindLabel(row, subagentRow);
  const label = identity ? agentNameText(identity) : fallbackLabel;
  const primary = primaryText(row);
  // 父块运行态只由父工具决定（ZCode agent.tsx 的边界注释）：镜像行的 status
  // 不参与覆盖，避免协议到达顺序不同步时父块显示"运行中+扫描脸"。
  const status = agentFaceStatus(row);
  const childSessionId =
    subagentRow?.childSessionId ??
    row.output?.text.match(/childSessionId:\s*(\S+)/)?.[1];
  // 照 ZCode：显式配置色优先（内置 Explore=cyan → 青绿），工具入参/输出里的
  // `color` 次之，再按名字散列；身份未就绪时保持中性，不用翻译文案散列。
  const configuredColor =
    useToolPresentationCapabilities().agentColor?.(identity ?? "") ??
    readAgentColorFromRecord(inputRecord(row)) ??
    readAgentColorFromRecord(outputRecord(row));
  const identityColor = configuredColor
    ? SUBAGENT_WORKFLOW_COLOR[configuredColor]
    : identity
      ? agentColor(undefined, identity)
      : "var(--color-foreground-subtle)";
  const canOpen = childSessionId !== undefined && onOpenChildSession !== undefined;

  // 照 ZCode：摘要与身份名重复时不再显示，等待态用状态词替换。
  // 比较基准是**未美化**的 name（ZCode 同款），否则 `general-purpose` 与
  // `General Purpose` 不相等，会多出一句无意义的重复摘要。
  const hasDuplicateSummary = primary.trim() === (identity ?? fallbackLabel).trim();
  const showPendingInSummary = hasDuplicateSummary && status === "pending";
  const summaryText = hasDuplicateSummary
    ? showPendingInSummary
      ? statusText(row, status)
      : ""
    : primary;

  // 照 ZCode：运行/完成不显示状态文字（完成靠头像勾、运行靠表情），
  // 只有等待/失败/停止保留状态词与图标。
  const showStatusLabel = !showPendingInSummary && status !== "running" && status !== "done";
  const statusIndicator =
    status === "failed" ? (
      <XIcon aria-hidden className="size-3.5" />
    ) : status === "stopped" ? (
      <SquareIcon aria-hidden className="size-3.5" />
    ) : null;
  // 失败详情照 ZCode `statusTooltip`：原生 title 可悬停查看，避免只显示"失败"。
  const failureText = status === "failed" ? row.error?.message?.trim() : undefined;

  const activate = (): void => {
    // 照 ZCode `openSubagentSessionFromSummary`：用单个 request 对象传身份，
    // 右侧 tab 头像据此取配置色（内置 Explore 青绿）。
    if (canOpen && childSessionId) {
      onOpenChildSession?.({ childSessionId, subagentType: identity ?? fallbackLabel, title: primary });
    }
  };

  return (
    <div
      data-row-id={row.rowId}
      role={canOpen ? "button" : undefined}
      tabIndex={canOpen ? 0 : undefined}
      aria-label={canOpen ? t("chat.toolCall.agent.openInSidePane") : undefined}
      onClick={canOpen ? activate : undefined}
      onKeyDown={
        canOpen
          ? (event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                activate();
              }
            }
          : undefined
      }
      title={primary}
      className={cn(
        "group/tool-summary inline-flex max-w-full items-center gap-2 self-start text-ui-base transition-colors",
        canOpen &&
          "cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-input-border-focused)]",
      )}
    >
      {/* 用块级 flex，避免名字行盒的基线留白使头像与名字高于摘要。 */}
      <span className="flex items-center gap-2" style={{ color: identityColor }}>
        <WorkflowAgentFace
          name={identity ?? fallbackLabel}
          avatarIndex={undefined}
          color={identityColor}
          state={faceStateForAgentStatus(status)}
          showCompletionMark={status === "done"}
          className="size-4 min-h-4! min-w-4!"
        />
        <span
          className="inline-flex max-w-36 items-center truncate text-ui-base font-normal leading-[1.5]"
          title={identity ?? fallbackLabel}
        >
          {label}
        </span>
      </span>
      {summaryText.length > 0 ? (
        <span className="min-w-0 max-w-full truncate text-[var(--color-foreground-subtlest)]">
          {summaryText}
        </span>
      ) : null}
      {showStatusLabel && statusIndicator ? (
        <span
          className="inline-flex shrink-0 items-center gap-1.5 text-[var(--color-foreground-subtle)]"
          title={failureText}
        >
          {statusIndicator}
          <span className="whitespace-nowrap">{statusText(row, status)}</span>
        </span>
      ) : null}
    </div>
  );
}

/**
 * 孤立的 subagent 行渲染出口（历史数据：没有配对到 Agent 工具行时）。
 *
 * 照 ZCode `ConversationRowView` 的 `SubagentRowView`：**只给一行异常兜底摘要**
 * （`{subagentType} · {status} — {summaryText}`），不再生成第二套头像行与
 * 下钻入口——配对失败的 subagent 行不该在父对话里长成一张"子会话卡片"。
 */
export function SubagentRowStandalone({
  row,
}: {
  row: ConversationRowOf<"subagent">;
}) {
  const summary = `${row.subagentType} · ${row.status}${row.summaryText ? ` — ${row.summaryText}` : ""}`;
  return (
    <div className="text-ui-sm text-[var(--color-foreground-subtle)]">{summary}</div>
  );
}
