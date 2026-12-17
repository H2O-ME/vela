import { ChevronRight, LoaderCircle } from "lucide-react";
import type { TurnHeaderRow } from "@vela/shared";
import { cn } from "../lib/cn.js";
import { formatWorkDuration } from "../lib/workDuration.js";
import { useSecondClock } from "../lib/secondClock.js";
import { t } from "../i18n/messages.js";

/**
 * 轮状态行与运行指示（从 ConversationTimeline 拆出，行数上限）。
 *
 * 文案与口径照 ZCode `AssistantHistoryStatus` / `ChatLoading`：
 * - 完成轮显示「已工作 N」，中断轮「已停止」，失败轮仍按工时显示；
 * - 运行指示用扫光文字 + 等宽计时，计时来自 header.startedAt。
 */

export function WorkingIndicator({ startedAt }: { startedAt: number | null }) {
  const secondNow = useSecondClock(startedAt !== null);
  const elapsedMs =
    startedAt === null ? 0 : Math.max(0, secondNow - startedAt);

  return (
    <div
      role="status"
      data-zcode-chat-loading-animate=""
      className="inline-flex w-fit items-center gap-2 text-ui-base text-[var(--color-foreground-subtle)]"
    >
      <LoaderCircle
        className="size-3.5 shrink-0 motion-safe:animate-spin"
        strokeWidth={2}
        aria-hidden="true"
      />
      <span className="animated-gradient-text">
        {t("chat.loading.working")}
      </span>
      {startedAt !== null ? (
        <span className="font-mono text-ui-caption text-[var(--color-foreground-subtlest)] tabular-nums">
          {formatWorkDuration(elapsedMs)}
        </span>
      ) : null}
    </div>
  );
}

/** 轮状态行：对齐 ZCode `AssistantHistoryStatus` 的左对齐文案 + 底部分隔线。 */
export function TurnHistoryStatus({
  header,
  open,
  collapsible,
  onToggle,
}: {
  header: TurnHeaderRow;
  open: boolean;
  collapsible: boolean;
  onToggle: () => void;
}) {
  const running = header.state === "running";
  const now = useSecondClock(running);
  const label = running
    ? t("chat.history.workingFor", { duration: formatWorkDuration(Math.max(0, now - header.startedAt)) })
    : workStatusLabel(header);
  const content = (
    <>
      <span className={cn("truncate", running && "animated-gradient-text")}>{label}</span>
      {collapsible ? (
        <ChevronRight
          aria-hidden="true"
          className={cn(
            "size-4 shrink-0 text-foreground-subtlest transition-transform duration-150 group-hover/history-message:text-foreground motion-reduce:transition-none",
            open ? "rotate-90" : "rotate-0",
          )}
          strokeWidth={2}
        />
      ) : null}
    </>
  );

  return (
    <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-2 border-b border-border/50 pb-2">
      {collapsible ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="summary-hover-text group/history-message inline-flex max-w-full cursor-pointer items-center gap-2 text-left text-ui-base tabular-nums text-foreground-subtle"
        >
          {content}
        </button>
      ) : (
        <span className="inline-flex max-w-full items-center text-ui-base tabular-nums text-foreground-subtle">
          {content}
        </span>
      )}
    </div>
  );
}

function workStatusLabel(header: TurnHeaderRow): string {
  if (header.state === "completedInterrupted") return t("chat.history.stopped");
  // ZCode 的失败轮 workStatus 仍是 completed，状态行照常显示"已工作 N"；
  // 失败细节由强制展开的工具行/错误行呈现，不在状态行重复贴"失败"。
  const durationMs =
    header.activeMs ??
    (header.endedAt !== undefined
      ? Math.max(0, header.endedAt - header.startedAt)
      : header.modelDurationMs);
  if (durationMs !== undefined && durationMs > 0) {
    return t("chat.history.workedFor", {
      duration: formatWorkDuration(durationMs),
    });
  }
  return t("chat.history.worked");
}
