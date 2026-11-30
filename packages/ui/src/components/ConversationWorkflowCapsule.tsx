import { useRef, useState } from "react";
import {
  Ban,
  CheckCircle2,
  ChevronDown,
  Circle,
  CircleDashed,
  PauseCircle,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import type { WorkflowEvent, WorkflowRunStatus } from "@vela/shared";
import { cn } from "../lib/cn.js";
import { t } from "../i18n/messages.js";
import type { MessageId } from "../i18n/messages.js";
import { useVelaStore } from "../store/StoreProvider.js";
import { Button } from "./ui/button.js";
import { MenuPopover } from "./ui/menu-popover.js";

/**
 * 工作流进度胶囊（expert 线的 Vela 进度 UI）。
 *
 * ZCode 没有桌面端 workflow 进度 UI（`/expert` 是 TUI 命令，响应以文本回显），
 * 因此这里没有可对齐的组件：外壳与交互直接复用计划胶囊
 * （`ConversationPlanCapsule` 的 h-8 药丸 + 向上 MenuPopover），
 * 只承载 ZCode 已有的语义——run 状态、当前 phase、事件尾与
 * cancel/retry/resume（对应 `/expert stop|resume` 与 `retryWorkflow`）。
 */

const STATUS_LABEL_KEY: Record<WorkflowRunStatus, MessageId> = {
  cancelled: "chat.capsule.workflow.cancelled",
  completed: "chat.capsule.workflow.completed",
  failed: "chat.capsule.workflow.failed",
  paused: "chat.capsule.workflow.paused",
  pending: "chat.capsule.workflow.pending",
  running: "chat.capsule.workflow.running",
};

const STATUS_ICON: Record<WorkflowRunStatus, LucideIcon> = {
  cancelled: Ban,
  completed: CheckCircle2,
  failed: XCircle,
  paused: PauseCircle,
  pending: Circle,
  running: CircleDashed,
};

const STATUS_ICON_CLASS: Record<WorkflowRunStatus, string> = {
  cancelled: "text-[var(--color-foreground-subtlest)]",
  completed: "text-[var(--color-success)]",
  failed: "text-[var(--color-danger)]",
  paused: "text-[var(--color-warning)]",
  pending: "text-[var(--color-foreground-subtlest)]",
  running: "text-[var(--color-foreground-subtle)]",
};

/** phase id → 中名；未知 phase 原样显示（定义可扩展，不能让 UI 崩）。 */
function phaseLabel(phase: string | null): string | null {
  switch (phase) {
    case null:
      return null;
    case "clarify":
      return t("chat.workflow.phase.clarify");
    case "task_analysis":
      return t("chat.workflow.phase.task_analysis");
    case "arch_decompose":
      return t("chat.workflow.phase.arch_decompose");
    case "env_setup":
      return t("chat.workflow.phase.env_setup");
    case "meta_prompt":
      return t("chat.workflow.phase.meta_prompt");
    case "exec":
      return t("chat.workflow.phase.exec");
    case "final_critic":
      return t("chat.workflow.phase.final_critic");
    case "complete":
      return t("chat.workflow.phase.complete");
    default:
      return phase;
  }
}

function formatEventTime(timestamp: string): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** 事件行文案：runtime 的 message 优先，缺省回落到「阶段 · 事件类型」。 */
function eventLabel(event: WorkflowEvent): string {
  if (event.message) return event.message;
  const phase = phaseLabel(event.phase ?? null);
  return phase ? `${phase} · ${event.type}` : event.type;
}

export function ConversationWorkflowCapsule() {
  const run = useVelaStore((state) => state.workflowRun);
  const activeSessionId = useVelaStore((state) => state.activeSessionId);
  const events = useVelaStore((state) => state.workflowEvents);
  const cancelWorkflow = useVelaStore((state) => state.cancelWorkflow);
  const retryWorkflow = useVelaStore((state) => state.retryWorkflow);
  const resumeWorkflow = useVelaStore((state) => state.resumeWorkflow);
  const dismissWorkflow = useVelaStore((state) => state.dismissWorkflow);
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  // 修复原因：workflowRun 是 Host 单 run 的全局投影，之前胶囊无条件渲染，
  // 切到别的会话后仍显示发起会话的进度条（用户报"悬浮窗在所有会话显示"）。
  // 快照已带父会话 sessionId，这里按当前会话过滤：无 sessionId 的老投影
  // （事件先于快照到达的极短窗口）也隐藏，避免同一个 run 串到其它会话。
  if (!run || run.sessionId !== activeSessionId) return null;

  const Icon = STATUS_ICON[run.status];
  const running = run.status === "running";
  const paused = run.status === "paused";
  const failed = run.status === "failed";
  const phase = phaseLabel(run.phase);

  return (
    // 外壳照计划胶囊：居中 h-8 药丸、0.5px 边框、input 底色 + 软阴影。
    <div className="mx-auto w-full max-w-6xl px-4 pb-4 @md/conversation:px-6">
      <div className="flex flex-col items-center">
        <button
          ref={triggerRef}
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          className="flex h-8 min-w-min max-w-72 items-center gap-1.5 rounded-full border-[0.5px] border-[var(--color-input-border)] bg-[var(--color-input)] pl-2 pr-2.5 text-ui-base text-[var(--color-foreground)] shadow-[var(--shadow-composer-soft)] backdrop-blur-md transition-colors hover:bg-[var(--color-surface-hover)]"
        >
          <Icon
            className={cn(
              "size-4 shrink-0",
              STATUS_ICON_CLASS[run.status],
              running && "animate-spin",
            )}
            strokeWidth={1.8}
            aria-hidden="true"
          />
          <span className="min-w-0 truncate">
            {t(STATUS_LABEL_KEY[run.status])}
          </span>
          {phase ? (
            <span className="min-w-0 truncate text-ui-sm text-[var(--color-foreground-subtle)]">
              {phase}
            </span>
          ) : null}
          <ChevronDown
            className={cn(
              "size-3.5 shrink-0 text-[var(--color-foreground-subtlest)] transition-transform",
              open && "rotate-180",
            )}
            strokeWidth={2}
            aria-hidden="true"
          />
        </button>
        <MenuPopover
          open={open}
          onClose={() => setOpen(false)}
          anchorRef={triggerRef}
          align="center"
          side="top"
          className="w-80 max-h-[min(60dvh,60vh)] max-w-[calc(100vw-1.5rem)] overflow-y-auto rounded-xl p-2 shadow-[var(--shadow-status-panel)]"
        >
          <div className="flex flex-col gap-2">
            {/* 任务原文：截断展示，完整内容在快照里（不另开详情页）。 */}
            <p className="line-clamp-3 break-words px-2 pt-1 text-ui-sm leading-5 text-[var(--color-foreground-subtle)]">
              {run.task || "—"}
            </p>
            {events.length > 0 ? (
              <div className="flex flex-col gap-0.5">
                <span className="px-2 text-ui-sm text-[var(--color-foreground-subtlest)]">
                  {t("chat.workflow.events")}
                </span>
                {events.map((event, index) => (
                  <div
                    key={`${event.timestamp}:${event.type}:${index}`}
                    className="flex min-h-7 items-start gap-2 rounded-lg px-2 py-1 text-ui-sm hover:bg-[var(--color-hover)]"
                  >
                    <span className="shrink-0 tabular-nums text-[var(--color-foreground-subtlest)]">
                      {formatEventTime(event.timestamp)}
                    </span>
                    <span className="min-w-0 flex-1 break-words leading-5 text-[var(--color-foreground-subtle)]">
                      {eventLabel(event)}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
            <div className="flex items-center justify-end gap-1 border-t border-[var(--color-border)] px-1 pt-1">
              {running ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-[var(--color-foreground-subtle)] hover:text-[var(--color-foreground)]"
                  onClick={() => void cancelWorkflow()}
                >
                  {t("chat.workflow.cancel")}
                </Button>
              ) : null}
              {paused || failed ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-[var(--color-foreground-subtle)] hover:text-[var(--color-foreground)]"
                  onClick={() => void retryWorkflow()}
                >
                  {t("chat.workflow.retry")}
                </Button>
              ) : null}
              {paused || failed ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-[var(--color-foreground-subtle)] hover:text-[var(--color-foreground)]"
                  onClick={() => void resumeWorkflow()}
                >
                  {t("chat.workflow.resume")}
                </Button>
              ) : null}
              <Button
                variant="ghost"
                size="sm"
                className="text-[var(--color-foreground-subtle)] hover:text-[var(--color-foreground)]"
                onClick={() => {
                  setOpen(false);
                  dismissWorkflow();
                }}
              >
                {t("chat.workflow.dismiss")}
              </Button>
            </div>
          </div>
        </MenuPopover>
      </div>
    </div>
  );
}
