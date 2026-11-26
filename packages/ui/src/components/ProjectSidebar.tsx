import { Fragment, useEffect, useMemo, useState } from "react";
import {
  FolderOpen,
  Loader2,
  MessageCirclePlus,
  Settings,
} from "lucide-react";
import { useVelaStore } from "../store/StoreProvider.js";
import { Button } from "./ui/button.js";
import { Sidebar, SidebarDragRegion, SidebarListHeader } from "./Sidebar.js";
import { SidebarTaskRow } from "./SidebarTaskRow.js";
import {
  formatSidebarRelativeTime,
  sidebarTimelineHeadings,
  type SidebarTimelineHeading,
} from "../lib/sidebarTimeline.js";
import { t, type MessageId } from "../i18n/messages.js";

/**
 * 项目与会话导航栏。
 *
 * 布局照 ZCode `ProjectSidebar` 的 **timeline 视图**（`view === "timeline"`）：
 *
 *   h-12 拖动区
 *   ├ 导航块 px-2 py-3（新建任务，h-8 整行 + 右侧快捷键）
 *   └ 列表区 border-t pt-3
 *     ├ 列表头 px-2 pb-2（标题 text-ui-base font-medium）
 *     └ 日期分组 + 两行任务行（外层 px-2，不渲染项目分区）
 *   footer px-4 pt-2 pb-4（Settings）
 *
 * 与 ZCode 的差异：
 * - 只实现 timeline 视图；ZCode 另有 projects / grouped / unread 三种视图与视图切换。
 * - ZCode 列表头有搜索（命令面板）入口；Vela 尚无命令面板，先不放置空按钮。
 * - ZCode 导航块还有「自动化」「插件市场」；Vela 没有对应能力，不伪造入口。
 * - ZCode footer 是账号区；Vela 没有账号体系，footer 承载唯一的 Settings 入口。
 */
export function ProjectSidebar({ onOpenSettings }: { onOpenSettings(): void }) {
  const projects = useVelaStore((state) => state.projects);
  const sessions = useVelaStore((state) => state.sessions);
  const activeProjectId = useVelaStore((state) => state.activeProjectId);
  const activeSessionId = useVelaStore((state) => state.activeSessionId);
  const loadingSessions = useVelaStore((state) => state.loadingSessions);

  const selectSession = useVelaStore((state) => state.selectSession);
  const createSession = useVelaStore((state) => state.createSession);
  const addProject = useVelaStore((state) => state.addProject);

  const [adding, setAdding] = useState(false);

  const activeProject = projects.find((project) => project.id === activeProjectId) ?? null;

  // 日期分组标题：与渲染共用同一份降序会话，顺序变化处才插入标题。
  const sortedSessions = useMemo(() => sortSessionsByRecency(sessions), [sessions]);
  const headings = useMemo(
    () => sidebarTimelineHeadings(sortedSessions.map((session) => session.updatedAt), Date.now()),
    [sortedSessions],
  );

  // Ctrl/Cmd+N 与 ZCode 的 `newTask` 快捷键一致：有项目时新建会话。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
      if (event.key.toLowerCase() !== "n") return;
      event.preventDefault();
      if (activeProjectId) void createSession();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeProjectId, createSession]);

  const shortcutLabel = window.vela?.platform === "darwin" ? "⌘N" : "Ctrl+N";

  async function handleAddProject() {
    const rootPath = await window.vela?.pickDirectory();
    if (!rootPath) return;
    setAdding(true);
    try {
      await addProject(rootPath);
    } finally {
      setAdding(false);
    }
  }

  return (
    <Sidebar>
      <SidebarDragRegion />

      {/* 对齐 ZCode ProjectSidebarNavigation：px-2 py-3，行高 h-8，快捷键靠右。 */}
      <div className="flex flex-none flex-col gap-1 px-2 py-3 app-no-drag">
        <button
          type="button"
          disabled={!activeProjectId}
          onClick={() => void createSession()}
          className="inline-flex h-8 w-full shrink-0 cursor-pointer items-center justify-stretch gap-2 overflow-hidden rounded-lg pl-2.5 pr-2.5 text-left transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)] disabled:cursor-not-allowed disabled:text-[var(--color-foreground-subtlest)] disabled:hover:bg-transparent disabled:hover:text-[var(--color-foreground-subtlest)]"
        >
          <span className="flex min-w-0 flex-1 items-center gap-2 text-ui-base">
            <MessageCirclePlus className="size-4 shrink-0" strokeWidth={1.8} />
            <span className="truncate">{t("taskList.newThread")}</span>
            <span className="ml-auto shrink-0 text-ui-xs font-normal text-[var(--color-foreground-subtlest)]">
              {shortcutLabel}
            </span>
          </span>
        </button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col border-t border-[var(--color-border)]/50 pt-3">
        <SidebarListHeader
          title={t("taskList.title")}
          action={
            loadingSessions ? (
              <Loader2
                className="mr-1 size-3.5 animate-spin text-[var(--color-foreground-subtle)]"
                strokeWidth={1.8}
              />
            ) : null
          }
        />

        <div className="relative flex min-h-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-x-hidden overflow-y-auto pb-3">
            {projects.length === 0 ? (
              <EmptyProjects onAdd={() => void handleAddProject()} adding={adding} />
            ) : (
              // 对齐 ZCode `ProjectTaskRows(kind="timeline")`：列表外层 px-2，
              // 日期标题 px-2.5，行本身 pl-2.5，形成 18px 的统一缩进。
              // ZCode 的 timeline 视图不渲染项目分区；切项目走 composer 顶部菜单。
              <div className="px-2">
                {sortedSessions.length === 0 ? (
                  <div className="px-8.5 py-2 text-ui-base text-[var(--color-foreground-subtlest)]">
                    {t("taskList.noTasks")}
                  </div>
                ) : (
                  sortedSessions.map((session, index) => (
                    <Fragment key={session.id}>
                      {headings[index] ? (
                        <SessionDateHeading heading={headings[index]} />
                      ) : null}
                      <SidebarTaskRow
                        title={
                          session.titleSource === "default"
                            ? t("taskList.untitled")
                            : session.title || t("taskList.untitled")
                        }
                        workspaceLabel={
                          activeProject?.name ?? projectName(projects, session.projectId)
                        }
                        timeLabel={formatSidebarRelativeTime(session.updatedAt)}
                        active={session.id === activeSessionId}
                        status={
                          session.phase === "error"
                            ? "error"
                            : session.phase === "running" ||
                                session.phase === "prewarming"
                              ? "loading"
                              : "none"
                        }
                        onClick={() => void selectSession(session.id)}
                      />
                    </Fragment>
                  ))
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 对齐 ZCode WorkspaceSidebarFooter 的外框：px-4 pt-2 pb-4。
          ZCode 这里是账号区；Vela 无账号体系，同一位置放 Settings 入口。 */}
      <footer className="flex flex-none flex-col gap-2.5 px-4 pb-4 pt-2 app-no-drag">
        <button
          type="button"
          onClick={onOpenSettings}
          className="flex h-9 min-w-0 items-center gap-2 rounded-lg px-2 text-left text-[var(--color-foreground-subtle)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)]"
        >
          <Settings className="size-4 shrink-0" strokeWidth={1.8} />
          <span className="min-w-0 flex-1 truncate text-ui-base font-medium">
            {t("settings.title")}
          </span>
        </button>
      </footer>
    </Sidebar>
  );
}

/** 会话按最近更新排序：日期分组算法要求降序输入。 */
function sortSessionsByRecency<T extends { updatedAt: number }>(sessions: T[]): T[] {
  return [...sessions].sort((a, b) => b.updatedAt - a.updatedAt);
}

function projectName(projects: { id: string; name: string }[], projectId: string): string {
  return projects.find((project) => project.id === projectId)?.name ?? "";
}

/** 日期段标题，文案与样式照 ZCode `ProjectTaskRows` 标题行。 */
function SessionDateHeading({ heading }: { heading: SidebarTimelineHeading }) {
  const label =
    heading.kind === "daysAgo"
      ? t("taskTimeline.daysAgo", { days: heading.days ?? 0 })
      : t(HEADING_MESSAGE_IDS[heading.kind]);

  return (
    <h3
      data-sidebar-timeline-date-heading={heading.key}
      className="px-2.5 pb-1 pt-2 text-ui-base font-medium text-[var(--color-foreground-subtle)]"
    >
      {label}
    </h3>
  );
}

const HEADING_MESSAGE_IDS: Record<
  Exclude<SidebarTimelineHeading["kind"], "daysAgo">,
  MessageId
> = {
  today: "taskTimeline.today",
  yesterday: "taskTimeline.yesterday",
  thisWeek: "taskTimeline.thisWeek",
  lastWeek: "taskTimeline.lastWeek",
  thisMonth: "taskTimeline.thisMonth",
  lastMonth: "taskTimeline.lastMonth",
  older: "taskTimeline.older",
};

function EmptyProjects({ onAdd, adding }: { onAdd(): void; adding: boolean }) {
  return (
    <div className="flex flex-col items-start gap-2 px-4 py-2">
      <p className="text-ui-base leading-relaxed text-[var(--color-foreground-subtlest)]">
        {t("vela.emptyProjects")}
      </p>
      <Button variant="secondary" size="sm" onClick={onAdd} disabled={adding}>
        {adding ? (
          <Loader2 className="size-3.5 animate-spin" strokeWidth={1.8} />
        ) : (
          <FolderOpen className="size-3.5" strokeWidth={1.8} />
        )}
        {t("vela.openFolder")}
      </Button>
    </div>
  );
}