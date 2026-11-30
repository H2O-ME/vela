import { ExternalLink } from "lucide-react";
import { AGENT_TYPE } from "@vela/shared";
import { cn } from "../lib/cn.js";
import { t } from "../i18n/messages.js";
import { WorkflowAgentFace, faceStateForToolStatus } from "./workflow/WorkflowAgentFace.js";
import { ToolElapsedTime, isRunningStatus, type ToolRow } from "./toolRowShared.js";

/**
 * Agent/Task 工具行（照 ZCode `ToolCallBlocks/renderers/agent.tsx` 的产品边界）。
 *
 * 与普通工具行的区别（ZCode 原注释同结论）：父对话里只保留**单行摘要**，
 * 不提供展开入口——完整 child timeline 从右侧面板 tab 查看
 * （`SubagentSessionPane`）。所以这一行没有 `usePersistedToolOpen`。
 *
 * 身份标签是 subagent_type（哪个 agent 在做事），摘要取 input.description；
 * 状态文字在非运行态补一句"已完成/已停止"，因为这一行没有轮状态行可依赖。
 *
 * 头像照 ZCode 用 `WorkflowAgentFace`：机身色按 agent 名字散列，表情由工具
 * 状态决定（运行 → 巡视、完成 → 开心、失败 → 沮丧、等待 → 省略号）。
 * 偏离：Vela 没有 workflow 的身份色配置（`agentColor` capability），
 * 也不显示完成徽标，状态区分只靠表情 + 行尾文字。
 */

/** Agent/Task 的输入摘要就是调用方写的任务描述（ZCode primaryText 同来源）。 */
function subagentDescription(row: ToolRow): string {
  if (typeof row.input === "object" && row.input !== null) {
    const value = (row.input as Record<string, unknown>).description;
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return "";
}

/**
 * 身份标签：subagent_type 缺省为 general-purpose（ZCode `getAgentKindLabel`
 * 同语义）。连字符换成空格以便展示（ZCode `AgentNameText` 同做法）。
 */
function subagentTypeLabel(row: ToolRow): string {
  if (typeof row.input === "object" && row.input !== null) {
    const value = (row.input as Record<string, unknown>).subagent_type;
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim().replace(/-/g, " ");
    }
  }
  return AGENT_TYPE.GeneralPurpose.replace(/-/g, " ");
}

export function SubagentToolCallRow({
  row,
  onOpenChildSession,
}: {
  row: ToolRow;
  onOpenChildSession?: (childSessionId: string) => void;
}) {
  const running = isRunningStatus(row.status);
  const failed = row.status === "error";
  const cancelled = row.status === "cancelled";
  const summary = subagentDescription(row);
  // childSessionId 来自启动回执（AgentBackgroundedOutput 的同一份事实）；
  // 行上没有结构化字段，按文本取一次即可，取不到就只是不可跳转。
  const childSessionId = row.output?.text.match(/childSessionId:\s*(\S+)/)?.[1];
  const openable =
    childSessionId !== undefined && onOpenChildSession !== undefined;

  const statusLabel = cancelled
    ? t("chat.toolCall.status.cancelled")
    : failed
      ? t("chat.toolCall.failed")
      : running
        ? t("chat.toolCall.agent.running")
        : t("chat.toolCall.agent.finished");

  return (
    <div className="flex w-full min-w-0 flex-col">
      <div className="group/tool-summary flex min-w-0 max-w-full items-center gap-2 self-start text-ui-base">
        <WorkflowAgentFace
          name={subagentTypeLabel(row)}
          avatarIndex={undefined}
          state={faceStateForToolStatus(row.status)}
          className="size-4 min-h-4! min-w-4!"
        />
        <span
          className={cn(
            "shrink-0 whitespace-nowrap font-normal capitalize",
            running && !failed
              ? "animated-gradient-text text-[var(--color-foreground-subtle)]"
              : failed
                ? "text-[var(--color-danger)]"
                : "text-[var(--color-foreground-subtle)]",
          )}
        >
          {subagentTypeLabel(row)}
        </span>
        {summary.length > 0 ? (
          <span className="min-w-0 max-w-full truncate text-[var(--color-foreground-subtlest)]">
            {summary}
          </span>
        ) : null}
        {running && !failed ? (
          <ToolElapsedTime startedAt={row.startedAt} />
        ) : (
          <span className="shrink-0 text-ui-sm text-[var(--color-foreground-subtlest)]">
            {statusLabel}
          </span>
        )}
        {openable ? (
          <button
            type="button"
            onClick={() => onOpenChildSession?.(childSessionId)}
            title={t("chat.toolCall.agent.open")}
            aria-label={t("chat.toolCall.agent.open")}
            className="shrink-0 rounded p-0.5 text-[var(--color-foreground-subtlest)] opacity-0 transition-opacity hover:text-[var(--color-foreground)] group-hover/tool-summary:opacity-100"
          >
            <ExternalLink
              className="size-3.5"
              strokeWidth={2}
              aria-hidden="true"
            />
          </button>
        ) : null}
      </div>
    </div>
  );
}
