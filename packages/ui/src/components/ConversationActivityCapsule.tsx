import { useState } from "react";
import { Bot, ChevronRight, CircleStop, MonitorActivity, SquareTerminal } from "lucide-react";
import type { BackgroundBashJob, EndedSubagentSummary, RunningSubagentSummary } from "@vela/shared";
import { BackgroundWorkStop } from "./BackgroundWorkStop.js";
import { t } from "../i18n/messages.js";
import { cn } from "../lib/cn.js";
import { formatWorkDuration } from "../lib/workDuration.js";
import { useSecondClock } from "../lib/secondClock.js";
import type { OpenSubagentSideTabRequest } from "../lib/sidePaneTabs.js";
import { useVelaStore } from "../store/StoreProvider.js";
import { StatusCapsule } from "./ComposerStatusRow.js";
import { Button } from "./ui/button.js";
import { WorkflowAgentFace, agentColor } from "./workflow/WorkflowAgentFace.js";
import { SUBAGENT_WORKFLOW_COLOR } from "./settings/subagentsSettingsShared.js";
import { useToolPresentationCapabilities } from "./workflow/toolPresentationCapabilities.js";

export type ActivityAgent = RunningSubagentSummary | EndedSubagentSummary;
const resultByStatus = { success: "completed", failed: "failed", cancelled: "stopped" } as const;
function isEnded(item: ActivityAgent): item is EndedSubagentSummary {
  return item.status === "success" || item.status === "failed" || item.status === "cancelled";
}

export function ActivityAvatar({ item, className }: { item: ActivityAgent; className?: string }) {
  const configured = useToolPresentationCapabilities().agentColor?.(item.subagentType);
  const result = isEnded(item) ? resultByStatus[item.status] : undefined;
  return (
    <WorkflowAgentFace avatarIndex={undefined} name={item.subagentType}
      color={configured ? SUBAGENT_WORKFLOW_COLOR[configured] : agentColor(undefined, item.subagentType)}
      state={item.status === "running" ? "scanning" : item.status === "success" ? "content" : item.status === "failed" ? "sad" : "waiting"}
      idle={item.status === "cancelled"} motionPaused={!!result} result={result}
      className={cn("relative size-4 min-h-4! min-w-4!", className)} />
  );
}

export function ConversationActivityCapsule({ onOpenChildSession, onOpenDirectory, onOpenBackgroundBash }: {
  onOpenChildSession(request: OpenSubagentSideTabRequest): void;
  onOpenDirectory(sessionId: string): void;
  onOpenBackgroundBash(sessionId: string, workId: string, title: string): void;
}) {
  const sessionId = useVelaStore((state) => state.activeSessionId);
  const { running, ended, endedTotal } = useVelaStore((state) => state.subagents);
  const stopSubagent = useVelaStore((state) => state.stopSubagent);
  const [stopping, setStopping] = useState<readonly string[]>([]);
  const jobs = useVelaStore((state) => state.backgroundWorks);
  if (!sessionId || (!running.length && !endedTotal && !jobs.length)) return null;

  const finished = ended ?? [];
  const issues = finished.filter((item) => item.status !== "success");
  const runningBash = jobs.filter((job) => job.status === "running");
  const endedBash = jobs.filter((job) => job.status !== "running");
  const activeCount = running.length + runningBash.length;
  const failed = issues.filter((item) => item.status === "failed").length +
    endedBash.filter((job) => job.status !== "completed" && job.status !== "cancelled").length;
  const cancelled = issues.filter((item) => item.status === "cancelled").length +
    endedBash.filter((job) => job.status === "cancelled").length;
  const label = activeCount ? "running" : failed ? "failed" : cancelled ? "stopped" : "completed";
  const avatars = activeCount > 0 && !running.length ? [] :
    [...running, ...(running.length || !issues.length ? finished.filter((item) => item.status === "success") : issues)]
      .slice(0, 3).sort((a, b) => Number(isEnded(b)) - Number(isEnded(a)));
  const items: (ActivityAgent | BackgroundBashJob)[] = [
    ...[...running, ...runningBash].sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0)),
    ...[...issues, ...endedBash].sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0)),
  ];
  const stop = async (control: NonNullable<RunningSubagentSummary["stopControl"]>) => {
    setStopping((ids) => [...ids, control.executionId]);
    try {
      await stopSubagent(control.taskId, control.executionId);
    } finally {
      setStopping((ids) => ids.filter((id) => id !== control.executionId));
    }
  };
  return (
    <StatusCapsule id="activity" label={t(`chat.capsule.activity.${label}`)}
      secondary={activeCount || failed || cancelled || endedTotal + endedBash.length}
      dataAttributes={{ "data-background-subagent-count": running.length, "data-background-bash-count": runningBash.length,
        "data-background-total-count": activeCount }}
      icon={avatars.length ? (
        <span className="isolate flex items-center">
          {avatars.map((item, index) => (
            <span key={item.childSessionId} className="relative -ml-1.5 size-4 shrink-0 first:ml-0" style={{ zIndex: index + 1 }}>
              <ActivityAvatar item={item} />
            </span>
          ))}
        </span>
      ) : <MonitorActivity className="size-4" />}>
      {(close) => (
        <>
          <ul className="max-h-72 overflow-y-auto overscroll-contain">
            {items.map((item) => {
              if ("taskKind" in item) {
                return <BashActivityRow key={item.workId} job={item} sessionId={sessionId}
                  onOpen={() => { close(); onOpenBackgroundBash(sessionId, item.workId, item.title); }} />;
              }
              const control = isEnded(item) ? null : item.stopControl;
              return (
                <ActivityRow key={item.childSessionId} item={item}
                  onOpen={() => { close(); onOpenChildSession({ childSessionId: item.childSessionId, subagentType: item.subagentType, title: item.title }); }}
                  stopping={!!control && stopping.includes(control.executionId)}
                  onStop={control ? () => void stop(control) : undefined} />
              );
            })}
          </ul>
          {endedTotal > 0 && (
            <div className={cn("shrink-0", items.length > 0 && "mt-1 border-t-[0.5px] border-border/50 pt-1")}>
              <button type="button" className="flex w-full items-center gap-2 rounded-lg p-2 text-left text-ui-base hover:bg-hover focus-visible:bg-hover"
                onClick={() => { close(); onOpenDirectory(sessionId); }}>
                <Bot className="size-4" />
                {t("chat.statusPanel.allAgents")}
                <span className="ml-auto text-ui-sm text-foreground-subtle tabular-nums">{endedTotal}</span>
                <ChevronRight className="size-4 text-foreground-subtle" />
              </button>
            </div>
          )}
        </>
      )}
    </StatusCapsule>
  );
}

function BashActivityRow({ job, sessionId, onOpen }: {
  job: BackgroundBashJob;
  sessionId: string;
  onOpen(): void;
}) {
  const running = job.status === "running";
  const now = useSecondClock(running);
  const duration = Math.max(0, (job.endedAt ?? now) - job.startedAt);
  return (
    <li data-work-id={job.workId} data-work-status={job.status}
      className="group relative flex min-w-0 items-start gap-2 rounded-lg p-2 hover:bg-hover">
      <button type="button" aria-label={`${t("chat.statusPanel.background")} · ${job.title}`} onClick={onOpen}
        className="absolute inset-0 rounded-lg" />
      <SquareTerminal aria-hidden className="pointer-events-none relative mt-0.5 size-4 shrink-0 text-foreground-subtle" />
      <div className="pointer-events-none relative flex min-w-0 flex-1 flex-col gap-1.5">
        <p className="line-clamp-2 text-ui-base leading-5 wrap-anywhere">{job.title}</p>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-ui-sm text-foreground-subtle">
          {!running && <span>{t(`chat.background.${job.status}`)}</span>}
          <span className="tabular-nums">{formatWorkDuration(duration)}</span>
          <BackgroundWorkStop sessionId={sessionId} job={job} />
        </div>
      </div>
    </li>
  );
}

function ActivityRow({ item, onOpen, stopping, onStop }: {
  item: ActivityAgent;
  stopping: boolean;
  onOpen(): void;
  onStop?: () => void;
}) {
  const ended = isEnded(item);
  const now = useSecondClock(!ended);
  const until = ended ? item.endedAt : now;
  return (
    <li data-child-session-id={item.childSessionId} data-work-status={item.status}
      className="group relative flex min-w-0 items-start gap-2 rounded-lg p-2 hover:bg-hover">
      <button type="button" aria-label={item.title} onClick={onOpen} className="absolute inset-0 rounded-lg" />
      <span className="pointer-events-none relative flex h-5 w-4 shrink-0 items-center justify-center">
        <ActivityAvatar item={item} />
      </span>
      <div className="pointer-events-none relative flex min-w-0 flex-1 flex-col gap-1.5">
        <span className="line-clamp-2 text-ui-base leading-5 wrap-anywhere">{item.title}</span>
        {ended && item.summary && item.summary.trim() !== item.title.trim() && (
          <span className="line-clamp-2 text-ui-sm wrap-anywhere text-foreground-subtle">{item.summary}</span>
        )}
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-ui-sm text-foreground-subtle">
          {ended && <span>{t(`chat.capsule.activity.${resultByStatus[item.status]}`)}</span>}
          {until != null && item.startedAt != null && <span className="tabular-nums">{formatWorkDuration(Math.max(0, until - item.startedAt))}</span>}
          {onStop && (
            <Button variant="ghost" size="xs" disabled={stopping} aria-busy={stopping} onClick={onStop}
              className="pointer-events-auto relative ml-auto h-6 px-1.5 text-ui-base font-normal text-foreground">
              <CircleStop className="size-3" />{t("chat.statusPanel.runningStop")}
            </Button>
          )}
        </div>
      </div>
    </li>
  );
}
