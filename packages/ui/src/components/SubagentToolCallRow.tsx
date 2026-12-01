import { SquareIcon, XIcon } from "lucide-react";
import { AGENT_TYPE, type ConversationRowOf } from "@vela/shared";
import { cn } from "../lib/cn.js";
import { t } from "../i18n/messages.js";
import {
  WorkflowAgentFace,
  agentColor,
  faceStateForToolStatus,
} from "./workflow/WorkflowAgentFace.js";
import type { FaceState } from "./workflow/workflowFaceMotion.js";
import { SUBAGENT_WORKFLOW_COLOR } from "./settings/subagentsSettingsShared.js";
import type { OpenSubagentSideTabRequest } from "../lib/sidePaneTabs.js";
import { useToolPresentationCapabilities } from "./workflow/toolPresentationCapabilities.js";
import { ToolElapsedTime, type ToolRow } from "./toolRowShared.js";

/**
 * Agent/Task 工具行（照 ZCode `ToolCallBlocks/renderers/agent.tsx` 逐条对齐）。
 *
 * 产品边界同 ZCode：父对话里只保留**单行摘要**，不提供展开入口——完整 child
 * timeline 从右侧面板查看。因此这一行没有 `usePersistedToolOpen`，也不放来源
 * badge（agent.tsx 把 sourceLabel 设为 undefined，避免与身份名重复）。
 *
 * 可见呈现照 ZCode：
 * - 头像机身色取身份色；完成时显示绿色勾徽标（`showCompletionMark`）；
 * - 身份名把连字符换空格并对每个单词首字母大写（`AgentNameText`）；
 * - 摘要取 description，与身份名重复时不再显示（等待态用状态词替换）；
 * - 运行/完成不显示状态文字（靠表情与勾区分），等待/失败/停止才显示；
 * - 整行是"在右侧打开"入口（ZCode `summaryAction` 的 role=button 形态）。
 *
 * 偏离 ZCode：Vela 的 ToolRow 没有子工具调用树（`childToolCalls`），因此运行
 * 态拿不到"最新子工具活动摘要"；耗时 `ToolElapsedTime` 是 Vela 补充的反馈。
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

function readInputString(row: ToolRow, key: string): string | undefined {
  if (typeof row.input === "object" && row.input !== null) {
    const value = (row.input as Record<string, unknown>)[key];
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return undefined;
}

/** 身份标签：subagent_type 缺省 general-purpose（ZCode `getAgentKindLabel` 同语义）。 */
function subagentType(row: ToolRow): string {
  return readInputString(row, "subagent_type") ?? AGENT_TYPE.GeneralPurpose;
}

/** 照 ZCode `AgentNameText`：连字符换空格 + 每个单词首字母大写。 */
function agentNameText(name: string): string {
  return name.replace(/-/g, " ").replace(/\b\p{L}/gu, (letter) => letter.toUpperCase());
}

/** 照 ZCode `getAgentPrimaryText`：description → subagent_type → 通用兜底。 */
function primaryText(row: ToolRow): string {
  const description = readInputString(row, "description");
  if (description) return description;
  const type = readInputString(row, "subagent_type");
  if (type) return agentNameText(type);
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
  // 照 ZCode：身份、childSessionId、终态、活动摘要优先取配对的 subagent 行；
  // 历史数据（没有 subagent 行）回退到工具行 input/output（ZCode 同样兼容旧数据）。
  const name = subagentRow?.subagentType ?? subagentType(row);
  const label = agentNameText(name);
  const primary = subagentRow?.summaryText || primaryText(row);
  const status: AgentFaceStatus = subagentRow
    ? subagentRow.status === "running"
      ? "running"
      : subagentRow.status === "success"
        ? "done"
        : subagentRow.status === "failed"
          ? "failed"
          : "stopped"
    : agentFaceStatus(row);
  const childSessionId =
    subagentRow?.childSessionId ??
    row.output?.text.match(/childSessionId:\s*(\S+)/)?.[1];
  // 照 ZCode `agent.tsx`：显式配置色优先（内置 Explore=cyan → 青绿），
  // 未配置时按名字取 workflow 色；身份未就绪时保持中性。
  const configuredColor = useToolPresentationCapabilities().agentColor?.(name);
  const identityColor = configuredColor
    ? SUBAGENT_WORKFLOW_COLOR[configuredColor]
    : agentColor(undefined, name);
  const canOpen = childSessionId !== undefined && onOpenChildSession !== undefined;

  // 照 ZCode：摘要与身份名重复时不再显示，等待态用状态词替换重复摘要。
  const hasDuplicateSummary = primary.trim() === label.trim();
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

  const activate = (): void => {
    // 照 ZCode `openSubagentSessionFromSummary`：用单个 request 对象传身份，
    // 右侧 tab 头像据此取配置色（内置 Explore 青绿）。
    if (canOpen && childSessionId) {
      onOpenChildSession?.({ childSessionId, subagentType: name, title: primary });
    }
  };

  return (
    <div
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
          name={name}
          avatarIndex={undefined}
          color={identityColor}
          state={subagentRow ? faceStateForAgentStatus(status) : faceStateForToolStatus(row.status)}
          showCompletionMark={status === "done"}
          className="size-4 min-h-4! min-w-4!"
        />
        <span
          className="inline-flex max-w-36 items-center truncate text-ui-base font-normal leading-[1.5]"
          title={name}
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
        <span className="inline-flex shrink-0 items-center gap-1.5 text-[var(--color-foreground-subtle)]">
          {statusIndicator}
          <span className="whitespace-nowrap">{statusText(row, status)}</span>
        </span>
      ) : null}
      {status === "running" ? <ToolElapsedTime startedAt={row.startedAt} /> : null}
    </div>
  );
}

/**
 * 孤立的 subagent 行渲染出口（历史数据：没有配对到 Agent 工具行时）。
 * ZCode 的 subagent 行未 claimed 时独立成行（`buildAssistantWorkRenderItems`），
 * 这里用同一套身份色/头像呈现，避免数据静默丢失。
 */
export function SubagentRowStandalone({
  row,
  onOpenChildSession,
}: {
  row: ConversationRowOf<"subagent">;
  onOpenChildSession?: (request: OpenSubagentSideTabRequest) => void;
}) {
  const configuredColor = useToolPresentationCapabilities().agentColor?.(row.subagentType);
  const identityColor = configuredColor
    ? SUBAGENT_WORKFLOW_COLOR[configuredColor]
    : agentColor(undefined, row.subagentType);
  const label = agentNameText(row.subagentType);
  const faceStatus: FaceState =
    row.status === "running"
      ? "scanning"
      : row.status === "success"
        ? "content"
        : row.status === "failed"
          ? "sad"
          : "waiting";
  const canOpen = row.childSessionId !== undefined && onOpenChildSession !== undefined;
  const activate = (): void => {
    if (canOpen && row.childSessionId) {
      onOpenChildSession?.({
        childSessionId: row.childSessionId,
        subagentType: row.subagentType,
        title: row.summaryText,
      });
    }
  };
  return (
    <div
      role={canOpen ? "button" : undefined}
      tabIndex={canOpen ? 0 : undefined}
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
      className={cn(
        "group/tool-summary inline-flex max-w-full items-center gap-2 self-start text-ui-base",
        canOpen && "cursor-pointer",
      )}
    >
      <span className="flex items-center gap-2" style={{ color: identityColor }}>
        <WorkflowAgentFace
          name={row.subagentType}
          avatarIndex={undefined}
          color={identityColor}
          state={faceStatus}
          showCompletionMark={row.status === "success"}
          className="size-4 min-h-4! min-w-4!"
        />
        <span className="inline-flex max-w-36 items-center truncate text-ui-base font-normal leading-[1.5]">
          {label}
        </span>
      </span>
      {row.summaryText ? (
        <span className="min-w-0 max-w-full truncate text-[var(--color-foreground-subtlest)]">
          {row.summaryText}
        </span>
      ) : null}
    </div>
  );
}
