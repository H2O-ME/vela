import { memo } from "react";
import { CircleCheckBig, Goal, Pause, Play, Trash2 } from "lucide-react";
import type { GoalState } from "@vela/shared";
import { t } from "../i18n/messages.js";
import { useVelaStore } from "../store/StoreProvider.js";
import { useSecondClock } from "../lib/secondClock.js";
import { formatWorkDuration } from "../lib/workDuration.js";
import { StatusCapsule } from "./ComposerStatusRow.js";
import { Button } from "./ui/button.js";

export function ConversationGoalCapsule() {
  const goal = useVelaStore((state) => state.goal);
  const goalSession = useVelaStore((state) => state.goalSession);
  const busy = useVelaStore((state) => state.control.phase === "running");
  const pausable = goal?.status === "active" || goal?.status === "verifying" || goal?.status === "notSatisfied";
  const now = useSecondClock(pausable && goal?.activeRunStartedAtMs != null && !goal.summaryHidden);
  if (!goal || goal.summaryHidden) return null;
  const elapsedMs = goal.timeUsedSeconds * 1000 +
    (pausable && goal.activeRunStartedAtMs != null ? Math.max(0, now - goal.activeRunStartedAtMs) : 0);
  const duration = formatWorkDuration(elapsedMs);
  const verified = goal.status === "verified";
  const status = t(`chat.goal.status.${goal.status}`);
  const action = pausable ? "pause" : goal.status === "paused" ? "resume" : null;
  return (
    <StatusCapsule id="goal" key={goal.targetId} title={goal.objective} label={goal.summaryTitle?.trim() || goal.objective}
      dataAttributes={{ "data-goal-status": goal.status }}
      icon={verified ? <CircleCheckBig className="size-4 text-success" /> : <Goal className="size-4" />}
      secondary={goal.status === "active" ? duration : verified ? null : status}>
      {(close) => (
        <section data-status-section="goal" className="min-w-0">
          <div className="px-2 pt-2 text-ui-base wrap-anywhere select-text">{goal.objective}</div>
          <div className="flex min-h-8 items-center justify-between gap-2 px-2 py-2 text-ui-sm text-foreground-subtle">
            <span className="tabular-nums" data-goal-elapsed-seconds={Math.floor(elapsedMs / 1000)}
              title={`${status} · ${goal.tokensUsed.toLocaleString()}${goal.tokenBudget ? ` / ${goal.tokenBudget.toLocaleString()}` : ""} tokens`}>
              {t("chat.target.elapsed", { duration })}
            </span>
            <div className="flex shrink-0 items-center gap-1">
              {verified && <CircleCheckBig className="size-4 text-success" aria-label={status} />}
              {action && <Button variant="ghost" size="sm" data-goal-action={action} disabled={busy && action === "resume"}
                onClick={() => void goalSession(action)}>
                {action === "pause" ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
                {t(`chat.target.${action}`)}
              </Button>}
              <Button variant="ghost" size="icon-sm" disabled={busy} aria-label={t("chat.goal.banner.clear")} title={t("chat.goal.banner.clear")}
                onClick={() => { close(); void goalSession("clear"); }}><Trash2 className="size-3.5" /></Button>
            </div>
          </div>
          <GoalIterations goal={goal} />
        </section>
      )}
    </StatusCapsule>
  );
}

// Host 的 iteration 从 1 起算，验证完成后已递增。只呈现真实的计划、验证与续跑指令。
const GoalIterations = memo(function GoalIterations({ goal }: { goal: GoalState }) {
  const plans = new Map(goal.iterations.map((entry) => [entry.iteration, entry.items] as const));
  const checks = new Map(goal.verifications.map((entry) => [entry.iteration, entry] as const));
  const indices = new Set([...plans.keys(), ...checks.keys()]);
  for (const check of checks.values()) {
    if (check.outcome === "notSatisfied" && check.nextAction && check.iteration < goal.iteration) indices.add(check.iteration + 1);
  }
  const rows = [...indices].map((iteration) => {
    const items = plans.get(iteration) ?? [];
    const completedCount = items.filter((item) => item.status === "completed").length;
    const check = checks.get(iteration);
    const completed = check ? check.outcome === "pass" : items.length > 0 && completedCount === items.length;
    const label = iteration === 1 ? goal.summaryTitle : checks.get(iteration - 1)?.nextAction;
    const title = label?.trim() || t("chat.summaryPanel.goalIterationValue", { count: iteration });
    return { iteration, title, completed, completedCount, total: items.length, check };
  }).sort((a, b) => Number(b.completed) - Number(a.completed) || a.iteration - b.iteration);
  return rows.map(({ iteration, title, completed, completedCount, total, check }) => (
    <div key={iteration} data-goal-iteration={iteration} data-goal-iteration-completed={completed}
      data-goal-verification-outcome={check?.outcome} title={check?.reason || title}
      className="flex min-w-0 cursor-default items-start gap-2 rounded-lg p-2 hover:bg-hover">
      {completed ? <span className="flex size-4 shrink-0 items-center justify-center rounded-full border border-success text-ui-xs text-success tabular-nums">{iteration}</span>
        : <Goal className="size-4 shrink-0 text-foreground-subtle" />}
      <p className="line-clamp-3 min-w-0 flex-1 text-ui-base leading-4 wrap-anywhere">{title}</p>
      {total > 0 && <span className="shrink-0 text-ui-sm text-foreground-subtle tabular-nums">{completedCount}/{total}</span>}
    </div>
  ));
});
