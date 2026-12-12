import { useEffect, useMemo, useState } from "react";
import { ArchiveRestore, Search, Trash2 } from "lucide-react";
import type { Session, SessionDeletionPreview } from "@vela/shared";
import { useVelaServices, useVelaStore } from "../../store/StoreProvider.js";
import { t } from "../../i18n/messages.js";
import { describeError } from "../../lib/errors.js";
import { formatSidebarRelativeTime } from "../../lib/sidebarTimeline.js";
import { Button } from "../ui/button.js";
import { toast } from "../ui/toast.js";
import { ConfirmDialog } from "../ui/prompt-dialog.js";
import { SettingsGroupCard } from "./SettingsControls.js";
import { cn } from "../../lib/cn.js";

/**
 * 「归档管理」分区（ZCode `project-sidebar/ArchiveManagement.tsx` 的 Vela 子集）。
 *
 * 永久删除走 ZCode 的两段式：先 `previewDeletion` 预检（blockedReason 逐项
 * 展示、确认键禁用），确认后带预检返回的 revision + 执行端生成的 operationId
 * 调 `permanentlyDelete`。侧栏删除是软删除（`remove`），与本分区无关。
 * ZCode 的批量删除带引用检查（分叉、附件、分享链接），依赖 tasks-index
 * 服务的能力，Vela 没有对应服务，不放「全部永久删除」入口。
 */

type ArchiveSort = "updated" | "created";

interface ArchiveGroup {
  key: string;
  projectId: string | null;
  name: string;
  sessions: Session[];
}

export function ArchivesSettingsSection() {
  const services = useVelaServices();
  const projects = useVelaStore((state) => state.projects);
  const loadSessions = useVelaStore((state) => state.loadSessions);
  const patchSession = useVelaStore((state) => state.patchSession);
  const removeSession = useVelaStore((state) => state.removeSession);

  const [sessions, setSessions] = useState<Session[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<ArchiveSort>("updated");
  const [deleteTarget, setDeleteTarget] = useState<Session | null>(null);
  /** null = 尚未拿到预检结果（检查中 / 已关闭）；blockedReason 非空时禁用确认。 */
  const [deletePreview, setDeletePreview] =
    useState<SessionDeletionPreview | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  async function refresh(): Promise<void> {
    setLoading(true);
    setError(null);
    try {
      const all = await services.sessionService.list({ includeArchived: true });
      setSessions(all.filter((session) => session.archived));
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const projectName = useMemo(() => {
    const map = new Map(projects.map((project) => [project.id, project.name]));
    return (projectId: string | null) =>
      map.get(projectId ?? "") ?? t("archives.removedProject");
  }, [projects]);

  const groups = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matched = needle
      ? sessions.filter((session) =>
          session.title.toLowerCase().includes(needle),
        )
      : sessions;
    const sorted = [...matched].sort((a, b) =>
      sort === "updated"
        ? b.updatedAt - a.updatedAt
        : b.createdAt - a.createdAt,
    );
    const map = new Map<string, ArchiveGroup>();
    for (const session of sorted) {
      const key = session.projectId ?? "none";
      let group = map.get(key);
      if (!group) {
        group = {
          key,
          projectId: session.projectId,
          name: projectName(session.projectId),
          sessions: [],
        };
        map.set(key, group);
      }
      group.sessions.push(session);
    }
    return [...map.values()];
  }, [projectName, query, sessions, sort]);

  async function unarchive(sessionId: string): Promise<void> {
    // patchSession 对归档会话会把它从 store 列表移除；取消归档后侧栏
    // 需要重新拉列表才能出现，这里显式刷新两个视图。
    await patchSession({ sessionId, archived: false });
    await loadSessions();
    await refresh();
    toast(t("settings.savedHint"), { variant: "success" });
  }

  /** 打开确认框即开始预检（ZCode confirm prepare 同职责）：检查期间禁用确认键。 */
  function openDeleteDialog(session: Session): void {
    setDeleteTarget(session);
    setDeletePreview(null);
    void services.sessionService
      .previewDeletion({ sessionId: session.id })
      .then((preview) => setDeletePreview(preview))
      .catch((cause) => {
        setDeleteTarget(null);
        setError(describeError(cause));
      });
  }

  async function confirmDelete(): Promise<void> {
    if (!deleteTarget || !deletePreview || deletePreview.blockedReason) return;
    setDeleteBusy(true);
    try {
      await services.sessionService.permanentlyDelete({
        sessionId: deleteTarget.id,
        revision: deletePreview.revision,
        // ZCode 同款：operationId 由执行端生成（crypto.randomUUID）。
        operationId: crypto.randomUUID(),
      });
      setDeleteTarget(null);
      setDeletePreview(null);
      await refresh();
    } catch (cause) {
      // revision 过期（预检后又有新行）等服务端拒绝：回到列表让用户重新检查。
      setError(describeError(cause));
      setDeleteTarget(null);
      setDeletePreview(null);
    } finally {
      setDeleteBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1 sm:max-w-xs">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-[var(--color-foreground-subtlest)]"
            strokeWidth={1.8}
            aria-hidden="true"
          />
          <input
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("archives.search")}
            aria-label={t("archives.search")}
            className="h-9 w-full rounded-xl border-[0.5px] border-[var(--color-border)] bg-transparent pl-8 pr-3 text-ui-base text-[var(--color-foreground)] outline-none placeholder:text-[var(--color-foreground-subtlest)] focus:border-[var(--color-input-border)]"
          />
        </div>
        <div
          role="group"
          aria-label={t("archives.sortLabel")}
          className="flex h-9 items-center rounded-xl border-[0.5px] border-[var(--color-border)] p-0.5"
        >
          {(["updated", "created"] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={sort === value}
              onClick={() => setSort(value)}
              className={cn(
                "h-7 rounded-lg px-2.5 text-ui-caption transition-colors",
                sort === value
                  ? "bg-[var(--color-surface-hover)] text-[var(--color-foreground)]"
                  : "text-[var(--color-foreground-subtle)] hover:text-[var(--color-foreground)]",
              )}
            >
              {t(
                value === "updated"
                  ? "archives.sort.updated"
                  : "archives.sort.created",
              )}
            </button>
          ))}
        </div>
      </div>

      {error ? (
        <div
          role="alert"
          className="flex items-center gap-3 text-ui-base text-[var(--color-danger)]"
        >
          <span>{t("archives.loadFailed")}</span>
          <Button variant="secondary" size="sm" onClick={() => void refresh()}>
            {t("archives.retry")}
          </Button>
        </div>
      ) : loading ? (
        <p
          role="status"
          className="py-8 text-ui-base text-[var(--color-foreground-subtle)]"
        >
          {t("archives.loading")}
        </p>
      ) : groups.length === 0 ? (
        <p className="py-12 text-center text-ui-base text-[var(--color-foreground-subtle)]">
          {t(query.trim() ? "archives.noResults" : "archives.empty")}
        </p>
      ) : (
        groups.map((group) => (
          <SettingsGroupCard key={group.key}>
            <div className="flex items-center justify-between border-b border-[var(--color-border)]/50 px-4 py-2.5">
              <span className="min-w-0 truncate text-ui-base font-medium text-[var(--color-foreground)]">
                {group.name}
              </span>
              <span className="text-ui-caption text-[var(--color-foreground-subtlest)]">
                {t("archives.count", { count: group.sessions.length })}
              </span>
            </div>
            {group.sessions.map((session) => (
              <div
                key={session.id}
                className="group/archiverow flex items-center justify-between gap-3 px-4 py-2.5"
              >
                <div className="min-w-0">
                  <div className="truncate text-ui-base text-[var(--color-foreground)]">
                    {session.title}
                  </div>
                  <div className="text-ui-caption text-[var(--color-foreground-subtlest)]">
                    {formatSidebarRelativeTime(session.updatedAt)}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover/archiverow:opacity-100 focus-within:opacity-100">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("archives.unarchive")}
                    title={t("archives.unarchive")}
                    onClick={() => void unarchive(session.id)}
                  >
                    <ArchiveRestore className="size-4" strokeWidth={1.8} />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("archives.delete")}
                    title={t("archives.deleteTask", { title: session.title })}
                    className="text-[var(--color-danger)]"
                    onClick={() => openDeleteDialog(session)}
                  >
                    <Trash2 className="size-4" strokeWidth={1.8} />
                  </Button>
                </div>
              </div>
            ))}
          </SettingsGroupCard>
        ))
      )}

      {loading ? null : (
        <p className="text-ui-caption text-[var(--color-foreground-subtlest)]">
          {t("archives.deleteDescription")}
        </p>
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        titleId="archives.delete"
        title={t("archives.deleteTask", { title: deleteTarget?.title ?? "" })}
        description={
          deletePreview
            ? deletePreview.blockedReason
              ? t(`archives.reason.${deletePreview.blockedReason}`)
              : [
                  t("archives.willDelete"),
                  `• ${t("archives.deleteItemSingle", {
                    title: deleteTarget?.title ?? "",
                    rows: deletePreview.rowCount,
                  })}`,
                  t("archives.deleteDescription"),
                ].join("\n")
            : t("archives.checkingDescription")
        }
        confirmLabel={
          deletePreview ? t("archives.delete") : t("archives.checking")
        }
        confirmDisabled={!deletePreview || !!deletePreview.blockedReason}
        destructive
        busy={deleteBusy}
        onConfirm={() => void confirmDelete()}
        onCancel={() => {
          setDeleteTarget(null);
          setDeletePreview(null);
        }}
      />
    </div>
  );
}
