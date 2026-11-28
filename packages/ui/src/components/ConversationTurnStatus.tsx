import { useEffect, useState } from "react";
import { ChevronRight, LoaderCircle } from "lucide-react";
import type { TurnHeaderRow } from "@vela/shared";
import { cn } from "../lib/cn.js";
import { formatWorkDuration } from "../lib/workDuration.js";
import { t } from "../i18n/messages.js";

/**
 * 轮状态行与运行指示（从 ConversationTimeline 拆出，行数上限）。
 *
 * 文案与口径照 ZCode `AssistantHistoryStatus` / `ChatLoading`：
 * - 完成轮显示「已工作 N」，中断轮「已停止」，失败轮仍按工时显示；
 * - 运行指示用扫光文字 + 等宽计时，计时来自 header.startedAt。
 */

export function WorkingIndicator({ startedAt }: { startedAt: number | null }) {
  const [elapsedMs, setElapsedMs] = useState(0);

  useEffect(() => {
    if (startedAt === null) return;
    const tick = () => setElapsedMs(Math.max(0, Date.now() - startedAt));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);

  return (
    <div
      role="status"
      className="inline-flex w-fit animate-in items-center gap-2 text-ui-base text-[var(--color-foreground-subtle)] fade-in-0 duration-200 motion-reduce:animate-none"
    >
      <LoaderCircle
        className="size-4 shrink-0 animate-spin"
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
  const label = workStatusLabel(header);
  const content = (
    <>
      <span className="truncate">{label}</span>
      {collapsible ? (
        <ChevronRight
          aria-hidden="true"
          className={cn(
            "size-4 shrink-0 text-[var(--color-foreground-subtlest)] opacity-70 transition-transform duration-200",
            open ? "rotate-90" : "rotate-0",
          )}
          strokeWidth={2}
        />
      ) : null}
    </>
  );

  return (
    <div className="flex w-full flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border)]/50 pb-2">
      {collapsible ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="group/history-message inline-flex max-w-full items-center gap-2 text-left text-ui-base text-[var(--color-foreground-subtle)] transition-colors focus-visible:outline-none"
        >
          {content}
        </button>
      ) : (
        <span className="inline-flex max-w-full items-center gap-2 text-ui-base text-[var(--color-foreground-subtle)]">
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
