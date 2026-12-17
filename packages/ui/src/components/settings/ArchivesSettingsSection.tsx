import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Folder, Trash2 } from "lucide-react";
import type { Session, SessionDeletionPreview } from "@vela/shared";
import { useVelaServices, useVelaStore } from "../../store/StoreProvider.js";
import { t } from "../../i18n/messages.js";
import { describeError } from "../../lib/errors.js";
import { formatSidebarRelativeTime } from "../../lib/sidebarTimeline.js";
import { Button } from "../ui/button.js";
import { toast } from "../ui/toast.js";
import { ConfirmDialog } from "../ui/prompt-dialog.js";
import { SettingsSearchInput, settingsSelectClass } from "./SettingsControls.js";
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
  const [project, setProject] = useState("all");
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(new Set());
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

  const projectOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const session of sessions) {
      const key = session.projectId ?? "none";
      if (!map.has(key)) map.set(key, projectName(session.projectId));
    }
    return [...map.entries()].map(([key, name]) => ({ key, name }));
  }, [projectName, sessions]);

  const groups = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matched = sessions.filter((session) => {
      if (project !== "all" && (session.projectId ?? "none") !== project) return false;
      return !needle || session.title.toLowerCase().includes(needle);
    });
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
  }, [project, projectName, query, sessions, sort]);

  function toggleGroup(key: string): void {
    setOpenGroups((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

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
      <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,13rem)]">
        <SettingsSearchInput
          value={query}
          onChange={setQuery}
          placeholder={t("archives.search")}
          ariaLabel={t("archives.search")}
          clearLabel={t("common.close")}
          className="min-w-0 sm:col-span-2 lg:col-span-1"
        />
        <div className="flex min-w-0 items-center gap-2">
          <label htmlFor="archive-sort" className="shrink-0 text-ui-base text-foreground-subtle">
            {t("archives.sortLabel")}
          </label>
          <div className="relative min-w-0 flex-1">
            <select
              id="archive-sort"
              value={sort}
              onChange={(event) => setSort(event.target.value as ArchiveSort)}
              aria-label={t("archives.sortLabel")}
              className={settingsSelectClass}
            >
              {(["updated", "created"] as const).map((value) => (
                <option key={value} value={value}>
                  {t(value === "updated" ? "archives.sort.updated" : "archives.sort.created")}
                </option>
              ))}
            </select>
            <ChevronDown
              className="pointer-events-none absolute right-2.5 top-1/2 size-4 -translate-y-1/2 text-foreground-subtle"
              strokeWidth={1.8}
              aria-hidden="true"
            />
          </div>
        </div>
        <div className="relative min-w-0">
          <select
            value={project}
            onChange={(event) => setProject(event.target.value)}
            aria-label="项目筛选"
            className={settingsSelectClass}
          >
            <option value="all">全部项目</option>
            {projectOptions.map((option) => (
              <option key={option.key} value={option.key}>
                {option.name}
              </option>
            ))}
          </select>
          <ChevronDown
            className="pointer-events-none absolute right-2.5 top-1/2 size-4 -translate-y-1/2 text-foreground-subtle"
            strokeWidth={1.8}
            aria-hidden="true"
          />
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
        groups.map((group) => {
          const open = openGroups.has(group.key);
          return (
            <section key={group.key} className="min-w-0">
              <div className="flex min-w-0 items-center gap-2">
                <h3 className="min-w-0 flex-1">
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => toggleGroup(group.key)}
                    className="flex w-full min-w-0 items-center gap-2 rounded-lg px-0 py-1 text-left font-medium text-foreground transition-colors hover:bg-transparent"
                  >
                    <Folder aria-hidden="true" className="size-4 shrink-0 text-foreground-subtle" />
                    <span className="min-w-0 truncate" title={group.name}>
                      {group.name}
                    </span>
                    <ChevronRight
                      aria-hidden="true"
                      className={cn(
                        "size-3.5 shrink-0 text-foreground-subtle transition-transform",
                        open && "rotate-90",
                      )}
                    />
                  </button>
                </h3>
                <span className="shrink-0 text-ui-sm text-foreground-subtle">
                  {t("archives.count", { count: group.sessions.length })}
                </span>
              </div>
              {open ? (
                <div className="mt-3 divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface px-4">
                  {group.sessions.map((session) => (
                    <div
                      key={session.id}
                      className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 py-3 sm:flex-nowrap"
                    >
                      <div className="min-w-0 flex-1 basis-full sm:basis-auto">
                        <p className="truncate text-ui-base font-medium text-foreground" title={session.title}>
                          {session.title}
                        </p>
                        <time className="text-ui-sm text-foreground-subtle">
                          {formatSidebarRelativeTime(session.updatedAt)}
                        </time>
                      </div>
                      <div className="ml-auto flex shrink-0 items-center gap-2">
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={t("archives.delete")}
                          title={t("archives.deleteTask", { title: session.title })}
                          onClick={() => openDeleteDialog(session)}
                        >
                          <Trash2 className="size-4 text-foreground-subtle" />
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => void unarchive(session.id)}
                        >
                          {t("archives.unarchive")}
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </section>
          );
        })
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
