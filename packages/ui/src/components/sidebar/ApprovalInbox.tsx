import { useId, useMemo, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { useVelaStore } from "../../store/StoreProvider.js";
import { t } from "../../i18n/messages.js";

/** 子任务委托的审批归到有权响应的父会话，每个会话占一行。 */
export function ApprovalInbox() {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const snapshot = useVelaStore((state) => state.approvalInbox);
  const sessions = useVelaStore((state) => state.sessions);
  const projects = useVelaStore((state) => state.projects);
  const directoryStatus = useVelaStore((state) => state.directoryStatus);
  const loadProjects = useVelaStore((state) => state.loadProjects);
  const selectApproval = useVelaStore((state) => state.selectApproval);
  const tasks = useMemo(() => {
    const grouped = new Map<string, { firstId: string; count: number }>();
    for (const ref of snapshot?.requests ?? []) {
      const task = grouped.get(ref.sessionId);
      if (task) task.count += 1;
      else grouped.set(ref.sessionId, { firstId: ref.interactionId, count: 1 });
    }
    return [...grouped];
  }, [snapshot]);

  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen(!open)}
        className="flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-left text-ui-base hover:bg-[var(--color-surface-hover)]"
      >
        <ShieldCheck
          className="size-4 shrink-0"
          strokeWidth={1.8}
          aria-hidden
        />
        {t("approval.inbox")}
        {tasks.length > 0 && (
          <span className="ml-auto rounded-md bg-[var(--color-selected)] px-1.5 tabular-nums">
            {tasks.length}
          </span>
        )}
      </button>
      {open && (
        <div
          id={listId}
          className="mt-1 max-h-[min(35vh,18rem)] overflow-y-auto"
        >
          {directoryStatus === "error" ? (
            <button type="button" className="px-3 py-2 text-ui-sm" onClick={() => void loadProjects().catch(() => {})}>
              {t("approval.directoryRetry")}
            </button>
          ) : !snapshot || directoryStatus !== "ready" || tasks.length === 0 ? (
            <p
              role="status"
              className="px-3 py-2 text-ui-sm text-[var(--color-foreground-subtle)]"
            >
              {t(
                !snapshot
                  ? "approval.unavailable"
                  : directoryStatus !== "ready"
                    ? "common.loading"
                    : "approval.empty",
              )}
            </p>
          ) : (
            tasks.map(([sessionId, task]) => {
              const session = sessions.find((entry) => entry.id === sessionId);
              const project = projects.find(
                (entry) => entry.id === session?.projectId,
              );
              return (
                <button
                  key={sessionId}
                  type="button"
                  onClick={() => void selectApproval(sessionId, task.firstId)}
                  className="flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left hover:bg-[var(--color-surface-hover)]"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-ui-base">
                      {session?.title && session.titleSource !== "default"
                        ? session.title
                        : t("taskList.untitled")}
                    </span>
                    <span className="block truncate text-ui-xs text-[var(--color-foreground-subtle)]">
                      {project?.name}
                    </span>
                  </span>
                  <span className="shrink-0 text-ui-sm">
                    {t("approval.requestCount", { count: task.count })}
                  </span>
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
