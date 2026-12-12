import { useRef, useState } from "react";
import { CircleCheckBig, Goal, Pause, Play, Trash2 } from "lucide-react";
import type { GoalState } from "@vela/shared";
import { cn } from "../lib/cn.js";
import { t } from "../i18n/messages.js";
import { useVelaStore } from "../store/StoreProvider.js";
import { useSecondClock } from "../lib/secondClock.js";
import { formatWorkDuration } from "../lib/workDuration.js";
import { MenuPopover } from "./ui/menu-popover.js";

/**
 * 目标胶囊（照 ZCode `ConversationStatusPanel` 的 goal `StatusCapsule`）。
 *
 * 结构对齐：与 todo / git / activity 胶囊同排（`ComposerStatusRow`），
 * 药丸形（h-8 rounded-full、0.5px input 边框、input 底色 + blur + 软阴影）。
 * - 主标签：`summaryTitle || objective`（长文本截断，title 给全文）；
 * - 副标签：active 显示实时用时（timeUsedSeconds + 当前跑动），其余状态显示状态名；
 * - 展开：向上浮出 popover，含目标全文、状态、迭代、用时、token 与
 *   暂停/恢复/清除动作（ZCode `GoalStatusSection` 的 Vela 子集）。
 *
 * 与旧 `ConversationGoalBanner` 的差异：横幅是独占一行、无操作入口；
 * ZCode 是状态行里的胶囊。`summaryHidden` 时整体不渲染（ZCode 同）。
 */
export function ConversationGoalCapsule() {
  const goal = useVelaStore((state) => state.goal);
  const goalSession = useVelaStore((state) => state.goalSession);
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  // 实时用时：active 且有跑动起点时按共享秒钟时钟推进；否则静态。
  const ticking = goal?.status === "active" && goal.activeRunStartedAtMs != null;
  const secondNow = useSecondClock(ticking);
  if (!goal || goal.summaryHidden) return null;

  const elapsedMs =
    goal.timeUsedSeconds * 1000 +
    (ticking && goal.activeRunStartedAtMs != null
      ? Math.max(0, secondNow - goal.activeRunStartedAtMs)
      : 0);
  const durationLabel = formatWorkDuration(Math.max(elapsedMs, 1000));
  const verified = goal.status === "verified";
  const statusLabel = t(`chat.goal.status.${goal.status}`);
  const label = goal.summaryTitle?.trim() || goal.objective;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        data-status-capsule="goal"
        data-goal-status={goal.status}
        title={goal.objective}
        onClick={() => setOpen((value) => !value)}
        className={cn(
          "grid h-8 min-w-min max-w-64 shrink-0 items-center gap-1.5 rounded-full border-[0.5px] border-[var(--color-input-border)] bg-[var(--color-input)] bg-clip-border pl-2 pr-2.5 text-ui-base shadow-[var(--shadow-composer-soft)] backdrop-blur-md transition-colors hover:bg-[var(--color-surface-hover)]",
          "grid-cols-[auto_minmax(0,1fr)_auto]",
        )}
      >
        <span className="flex h-4 w-4 shrink-0 items-center justify-center">
          {verified ? (
            <CircleCheckBig
              className="size-4 text-[var(--color-success)]"
              strokeWidth={1.8}
              aria-hidden="true"
            />
          ) : (
            <Goal
              className="size-4 text-[var(--color-foreground-subtle)]"
              strokeWidth={1.8}
              aria-hidden="true"
            />
          )}
        </span>
        <span className="min-w-0 overflow-hidden">
          <span className="block truncate">{label}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1 text-ui-sm tabular-nums text-[var(--color-foreground-subtle)]">
          {goal.status === "active" ? durationLabel : statusLabel}
        </span>
      </button>

      <MenuPopover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={triggerRef}
        side="top"
        align="center"
        className="w-80"
      >
        <div className="flex flex-col gap-2 p-1">
          <div className="flex items-start gap-2">
            <Goal
              className="mt-0.5 size-4 shrink-0 text-[var(--color-foreground-subtle)]"
              strokeWidth={1.8}
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1 text-ui-base break-words text-[var(--color-foreground)] select-text">
              {goal.objective}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-0.5 text-ui-sm text-[var(--color-foreground-subtle)]">
            <span data-goal-capsule-status="">{statusLabel}</span>
            <span>#{goal.iteration}</span>
            <span className="tabular-nums">{durationLabel}</span>
            <span className="tabular-nums">
              {goal.tokensUsed.toLocaleString()}
              {goal.tokenBudget ? ` / ${goal.tokenBudget.toLocaleString()}` : ""} tokens
            </span>
          </div>
          <div className="flex items-center gap-1 border-t border-[var(--color-border)]/60 pt-2">
            {goal.status === "active" ? (
              <GoalActionButton
                icon={<Pause className="size-3.5" strokeWidth={1.8} />}
                label={t("chat.goal.banner.pause")}
                onClick={() => {
                  setOpen(false);
                  void goalSession("pause");
                }}
              />
            ) : goal.status === "paused" ? (
              <GoalActionButton
                icon={<Play className="size-3.5" strokeWidth={1.8} />}
                label={t("chat.goal.banner.resume")}
                onClick={() => {
                  setOpen(false);
                  void goalSession("resume");
                }}
              />
            ) : null}
            <GoalActionButton
              icon={<Trash2 className="size-3.5" strokeWidth={1.8} />}
              label={t("chat.goal.banner.clear")}
              destructive
              onClick={() => {
                setOpen(false);
                void goalSession("clear");
              }}
            />
          </div>
        </div>
      </MenuPopover>
    </>
  );
}

function GoalActionButton({
  icon,
  label,
  destructive = false,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  destructive?: boolean;
  onClick(): void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-ui-sm transition-colors hover:bg-[var(--color-surface-hover)]",
        destructive
          ? "text-[var(--color-danger)]"
          : "text-[var(--color-foreground-subtle)] hover:text-[var(--color-foreground)]",
      )}
    >
      {icon}
      {label}
    </button>
  );
}
