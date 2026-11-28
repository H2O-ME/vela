import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { Project, Session } from "@vela/shared";
import {
  Clock,
  Folder,
  FolderPlus,
  ListFilter,
  Loader2,
  MessageCirclePlus,
  Search,
  Settings,
} from "lucide-react";
import { useVelaStore } from "../store/StoreProvider.js";
import { useAddProject } from "../lib/useAddProject.js";
import { isPrimaryModifier, matchesShortcut } from "../lib/keyboardShortcuts.js";
import { Sidebar, SidebarDragRegion, SidebarIconButton, SidebarListHeader } from "./Sidebar.js";
import { SidebarTaskRow } from "./SidebarTaskRow.js";
import { TaskSearchDialog } from "./TaskSearchDialog.js";
import {
  EmptyProjects,
  SessionDateHeading,
  SidebarProjectRow,
} from "./sidebar/SidebarParts.js";
import {
  ProjectContextItems,
  TaskContextItems,
} from "./sidebar/SidebarContextMenus.js";
import { MenuItem, MenuPopover } from "./ui/menu-popover.js";
import { ContextMenu, type ContextMenuPoint } from "./ui/context-menu.js";
import { ConfirmDialog, PromptDialog } from "./ui/prompt-dialog.js";
import {
  formatSidebarRelativeTime,
  sidebarTimelineHeadings,
} from "../lib/sidebarTimeline.js";
import { compareSessionListItemsWithRunningFirst } from "../lib/taskListOrdering.js";
import {
  readProjectExpanded,
  readProjectSidebarView,
  writeProjectExpanded,
  writeProjectSidebarView,
  type ProjectSidebarView,
} from "../lib/sidebarPreferences.js";
import { t } from "../i18n/messages.js";

type ContextTarget =
  | { kind: "task"; session: Session; point: ContextMenuPoint }
  | { kind: "project"; project: Project; point: ContextMenuPoint };

type RenameTarget =
  | { kind: "task"; id: string; value: string }
  | { kind: "project"; id: string; value: string };

type DeleteTarget =
  | { kind: "task"; id: string; label: string }
  | { kind: "project"; id: string; label: string };

/**
 * 项目与会话导航栏。
 *
 * 布局照 ZCode `ProjectSidebar`：
 *
 *   h-12 拖动区（徽标悬停变侧栏开关）
 *   ├ 导航块 px-2 py-3（新建任务 + 添加项目，h-8 整行 + 快捷键）
 *   └ 列表区 border-t pt-3
 *     ├ 列表头 px-2 pb-2（标题 + 搜索 + 视图菜单）
 *     └ 视图主体
 *        ├ 按项目：项目行（折叠/置顶/菜单）+ 项目下任务
 *        └ 最近更新：日期分组 + 任务行
 *   footer px-4 pt-2 pb-4（Settings）
 *
 * ZCode 的 grouped / unread 视图依赖任务分组与未读服务，Vela 没有对应
 * 数据源，因此视图菜单只提供「按项目」与「最近更新」，不放无法成立的选项。
 */
export function ProjectSidebar({
  onOpenSettings,
  onToggleSidebar,
  shortcutsEnabled = true,
}: {
  onOpenSettings(): void;
  onToggleSidebar?(): void;
  /** 设置页覆盖工作区时关闭全局快捷键，避免 Ctrl+K 同时打开两个搜索框。 */
  shortcutsEnabled?: boolean;
}) {
  const projects = useVelaStore((state) => state.projects);
  const sessions = useVelaStore((state) => state.sessions);
  const activeProjectId = useVelaStore((state) => state.activeProjectId);
  const activeSessionId = useVelaStore((state) => state.activeSessionId);
  const loadingSessions = useVelaStore((state) => state.loadingSessions);

  const selectSession = useVelaStore((state) => state.selectSession);
  const startNewTask = useVelaStore((state) => state.startNewTask);
  const updateProject = useVelaStore((state) => state.updateProject);
  const removeProject = useVelaStore((state) => state.removeProject);
  const patchSession = useVelaStore((state) => state.patchSession);
  const removeSession = useVelaStore((state) => state.removeSession);

  const { adding, addProject: handleAddProject } = useAddProject();
  const [view, setView] = useState<ProjectSidebarView>(readProjectSidebarView);
  const [expanded, setExpanded] = useState<Record<string, boolean>>(readProjectExpanded);
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const viewButtonRef = useRef<HTMLButtonElement>(null);
  const [contextTarget, setContextTarget] = useState<ContextTarget | null>(null);
  // 内容与开合分开：关闭时保留最后一份菜单内容，退出动画才不会闪成空框。
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<RenameTarget | null>(null);
  const [renameOpen, setRenameOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  // 两层排序（ZCode `taskListOrdering`）：运行中置顶且按 createdAt 稳定排序，
  // 不随流式事件互换位置；非运行层按 updatedAt 降序。
  const sortedSessions = useMemo(
    () => [...sessions].sort(compareSessionListItemsWithRunningFirst),
    [sessions],
  );
  const headings = useMemo(
    () => sidebarTimelineHeadings(sortedSessions.map((session) => session.updatedAt), Date.now()),
    [sortedSessions],
  );
  const sessionsByProject = useMemo(() => {
    const map = new Map<string, Session[]>(projects.map((project) => [project.id, []]));
    for (const session of sortedSessions) map.get(session.projectId)?.push(session);
    return map;
  }, [projects, sortedSessions]);
  const projectNames = useMemo(
    () => new Map(projects.map((project) => [project.id, project.name])),
    [projects],
  );

  function openContextMenu(target: ContextTarget): void {
    setContextTarget(target);
    setContextMenuOpen(true);
  }

  function closeContextMenu(): void {
    setContextMenuOpen(false);
  }

  // Ctrl/Cmd+N 新建任务、Ctrl/Cmd+K 搜索任务，与 ZCode 的快捷键一致。
  useEffect(() => {
    if (!shortcutsEnabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.shiftKey || event.altKey || !isPrimaryModifier(event)) return;
      if (matchesShortcut(event, "KeyN")) {
        event.preventDefault();
        if (activeProjectId) void startNewTask();
      } else if (matchesShortcut(event, "KeyK")) {
        // 确认框打开时不再叠一层搜索：两个浮层都有 window Escape 监听，
        // 叠在一起会一次关两层，且搜索 z-index 低于确认框、点不到。
        // ZCode 的 CommandCenter 是互斥模态，不存在这种叠加。
        if (renameOpen || deleteOpen) return;
        event.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeProjectId, deleteOpen, renameOpen, startNewTask, shortcutsEnabled]);

  // 搜索是模态层：打开时收起列表头菜单与右键菜单，避免两个浮层叠在一起。
  useEffect(() => {
    if (!searchOpen) return;
    setViewMenuOpen(false);
    closeContextMenu();
  }, [searchOpen]);

  function changeView(next: ProjectSidebarView): void {
    setView(next);
    writeProjectSidebarView(next);
    setViewMenuOpen(false);
  }

  function isProjectExpanded(projectId: string): boolean {
    return expanded[projectId] !== false;
  }

  function toggleProject(projectId: string): void {
    setExpanded((previous) => {
      const next = { ...previous, [projectId]: previous[projectId] === false };
      writeProjectExpanded(next);
      return next;
    });
  }

  async function createTaskInProject(projectId: string): Promise<void> {
    // 对齐 ZCode：新建任务只进入草稿态，首次发送才落会话行。
    await startNewTask(projectId);
  }

  function sessionTitle(session: Session): string {
    return session.titleSource === "default" || !session.title
      ? t("taskList.untitled")
      : session.title;
  }

  function openTaskContext(session: Session, event: React.MouseEvent): void {
    event.preventDefault();
    openContextMenu({
      kind: "task",
      session,
      point: { x: event.clientX, y: event.clientY },
    });
  }

  function openProjectContext(project: Project, event: React.MouseEvent): void {
    event.preventDefault();
    openContextMenu({
      kind: "project",
      project,
      point: { x: event.clientX, y: event.clientY },
    });
  }

  function openProjectMenu(project: Project, anchor: HTMLElement): void {
    const rect = anchor.getBoundingClientRect();
    openContextMenu({
      kind: "project",
      project,
      point: { x: Math.max(8, rect.right - 208), y: rect.bottom + 4 },
    });
  }

  async function archiveTask(session: Session): Promise<void> {
    closeContextMenu();
    await patchSession({ sessionId: session.id, archived: true });
  }

  async function submitRename(value: string): Promise<void> {
    if (!renameTarget) return;
    setBusy(true);
    try {
      if (renameTarget.kind === "task") {
        await patchSession({ sessionId: renameTarget.id, title: value });
      } else {
        await updateProject({ projectId: renameTarget.id, name: value });
      }
      setRenameOpen(false);
    } finally {
      setBusy(false);
    }
  }

  async function submitDelete(): Promise<void> {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      if (deleteTarget.kind === "task") await removeSession(deleteTarget.id);
      else await removeProject(deleteTarget.id);
      setDeleteOpen(false);
    } finally {
      setBusy(false);
    }
  }

  const shortcutLabel = window.vela?.platform === "darwin" ? "⌘N" : "Ctrl+N";

  function renderSessionRow(
    session: Session,
    workspaceLabel: string,
    variant: "default" | "timeline",
  ) {
    const sessionPhase = session.phase;
    return (
      <SidebarTaskRow
        key={session.id}
        title={sessionTitle(session)}
        workspaceLabel={workspaceLabel}
        timeLabel={formatSidebarRelativeTime(session.updatedAt)}
        variant={variant}
        active={session.id === activeSessionId}
        status={
          sessionPhase === "error"
            ? "error"
            : sessionPhase === "running" || sessionPhase === "prewarming"
              ? "loading"
              : "none"
        }
        onClick={() => void selectSession(session.id)}
        onDoubleClick={() => {
          setRenameTarget({ kind: "task", id: session.id, value: sessionTitle(session) });
          setRenameOpen(true);
        }}
        onContextMenu={(event) => openTaskContext(session, event)}
      />
    );
  }

  return (
    <Sidebar>
      <SidebarDragRegion onToggleSidebar={onToggleSidebar} />

      {/* 对齐 ZCode ProjectSidebarNavigation：px-2 py-3，行高 h-8，快捷键靠右。 */}
      <div className="flex flex-none flex-col gap-1 px-2 py-3 app-no-drag">
        <button
          type="button"
          disabled={!activeProjectId}
          // 没有项目时 Vela 无法建会话：禁用按钮必须说明原因，不能让点击没有反应。
          title={activeProjectId ? undefined : t("vela.newTaskRequiresProject")}
          onClick={() => void startNewTask()}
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
        <button
          type="button"
          disabled={adding}
          onClick={() => void handleAddProject()}
          className="inline-flex h-8 w-full shrink-0 cursor-pointer items-center gap-2 overflow-hidden rounded-lg px-2.5 text-left text-[var(--color-foreground-subtle)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)] disabled:cursor-not-allowed disabled:opacity-60"
        >
          {adding ? (
            <Loader2 className="size-4 shrink-0 animate-spin" strokeWidth={1.8} />
          ) : (
            <FolderPlus className="size-4 shrink-0" strokeWidth={1.8} />
          )}
          <span className="min-w-0 truncate text-ui-base">{t("workspaceSidebar.addProject")}</span>
        </button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col border-t border-[var(--color-border)]/50 pt-3">
        <SidebarListHeader
          title={t("taskList.title")}
          action={
            <>
              {loadingSessions ? (
                <Loader2
                  className="mr-0.5 size-3.5 shrink-0 animate-spin text-[var(--color-foreground-subtle)]"
                  strokeWidth={1.8}
                />
              ) : null}
              <SidebarIconButton
                label={t("vela.sidebar.searchTitle")}
                onClick={() => setSearchOpen(true)}
              >
                <Search />
              </SidebarIconButton>
              <SidebarIconButton
                buttonRef={viewButtonRef}
                label={t("project.view")}
                active={viewMenuOpen}
                onClick={() => setViewMenuOpen((open) => !open)}
              >
                <ListFilter />
              </SidebarIconButton>
            </>
          }
        />

        <MenuPopover
          open={viewMenuOpen}
          onClose={() => setViewMenuOpen(false)}
          anchorRef={viewButtonRef}
          side="bottom"
          align="end"
          className="w-44"
        >
          <MenuItem
            icon={<Folder />}
            selected={view === "projects"}
            onSelect={() => changeView("projects")}
          >
            {t("project.viewByProject")}
          </MenuItem>
          <MenuItem
            icon={<Clock />}
            selected={view === "timeline"}
            onSelect={() => changeView("timeline")}
          >
            {t("project.viewRecentlyUpdated")}
          </MenuItem>
        </MenuPopover>

        <div className="flex min-h-0 flex-1 flex-col">
          {projects.length === 0 ? (
            <EmptyProjects onAdd={() => void handleAddProject()} adding={adding} />
          ) : (
            <div
              key={view}
              className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto pb-3 animate-in fade-in-0 duration-150 motion-reduce:animate-none"
            >
              {view === "projects" ? (
                <div className="flex flex-col gap-1">
                  {projects.map((project) => {
                    const projectSessions = sessionsByProject.get(project.id) ?? [];
                    const open = isProjectExpanded(project.id);
                    return (
                      <section key={project.id} className="min-w-0">
                        <SidebarProjectRow
                          project={project}
                          open={open}
                          onToggle={() => toggleProject(project.id)}
                          onContextMenu={(event) => openProjectContext(project, event)}
                          onCreateTask={() => void createTaskInProject(project.id)}
                          onOpenMenu={(anchor) => openProjectMenu(project, anchor)}
                        />

                        {open ? (
                          projectSessions.length === 0 ? (
                            <div className="px-8.5 py-2 text-ui-base text-[var(--color-foreground-subtlest)]">
                              {t("taskList.noTasks")}
                            </div>
                          ) : (
                            <div className="mt-0.5 flex flex-col gap-0.5 pl-3 pr-2">
                              {projectSessions.map((session) =>
                                renderSessionRow(session, project.name, "default"),
                              )}
                            </div>
                          )
                        ) : null}
                      </section>
                    );
                  })}
                </div>
              ) : (
                <div className="px-2">
                  {sortedSessions.length === 0 ? (
                    <div className="px-8.5 py-2 text-ui-base text-[var(--color-foreground-subtlest)]">
                      {t("taskList.noTasks")}
                    </div>
                  ) : (
                    sortedSessions.map((session, index) => (
                      <Fragment key={session.id}>
                        {headings[index] ? <SessionDateHeading heading={headings[index]} /> : null}
                        {renderSessionRow(
                          session,
                          projectNames.get(session.projectId) ?? "",
                          "timeline",
                        )}
                      </Fragment>
                    ))
                  )}
                </div>
              )}
            </div>
          )}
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

      <TaskSearchDialog
        open={searchOpen}
        projects={projects}
        sessions={sessions}
        activeSessionId={activeSessionId}
        onSelect={(sessionId) => void selectSession(sessionId)}
        onClose={() => setSearchOpen(false)}
      />

      <ContextMenu
        open={contextMenuOpen}
        point={contextTarget?.point ?? null}
        onClose={closeContextMenu}
      >
        {contextTarget?.kind === "task" ? (
          <TaskContextItems
            session={contextTarget.session}
            onRename={() => {
              setRenameTarget({
                kind: "task",
                id: contextTarget.session.id,
                value: sessionTitle(contextTarget.session),
              });
              setRenameOpen(true);
              closeContextMenu();
            }}
            onArchive={() => void archiveTask(contextTarget.session)}
            onDelete={() => {
              setDeleteTarget({
                kind: "task",
                id: contextTarget.session.id,
                label: sessionTitle(contextTarget.session),
              });
              setDeleteOpen(true);
              closeContextMenu();
            }}
          />
        ) : contextTarget?.kind === "project" ? (
          <ProjectContextItems
            project={contextTarget.project}
            onCreateTask={() => {
              const project = contextTarget.project;
              closeContextMenu();
              void createTaskInProject(project.id);
            }}
            onRename={() => {
              setRenameTarget({
                kind: "project",
                id: contextTarget.project.id,
                value: contextTarget.project.name,
              });
              setRenameOpen(true);
              closeContextMenu();
            }}
            onTogglePin={() => {
              void updateProject({
                projectId: contextTarget.project.id,
                pinned: !contextTarget.project.pinned,
              });
              closeContextMenu();
            }}
            onRemove={() => {
              setDeleteTarget({
                kind: "project",
                id: contextTarget.project.id,
                label: contextTarget.project.name,
              });
              setDeleteOpen(true);
              closeContextMenu();
            }}
          />
        ) : null}
      </ContextMenu>

      <PromptDialog
        open={renameOpen}
        titleId="sidebar-rename-title"
        title={
          renameTarget?.kind === "project" ? t("vela.sidebar.renameProject") : t("taskList.rename")
        }
        label={
          renameTarget?.kind === "project"
            ? t("project.name")
            : t("taskList.renamePlaceholder")
        }
        initialValue={renameTarget?.value ?? ""}
        busy={busy}
        onCancel={() => setRenameOpen(false)}
        onConfirm={(value) => void submitRename(value)}
      />

      <ConfirmDialog
        open={deleteOpen}
        titleId="sidebar-delete-title"
        title={
          deleteTarget?.kind === "project"
            ? t("vela.sidebar.removeProjectTitle", { name: deleteTarget.label })
            : t("vela.sidebar.deleteTaskTitle", { name: deleteTarget?.label ?? "" })
        }
        description={
          deleteTarget?.kind === "project"
            ? t("vela.sidebar.removeProjectDescription")
            : t("vela.sidebar.deleteTaskDescription")
        }
        confirmLabel={
          deleteTarget?.kind === "project"
            ? t("vela.sidebar.removeProject")
            : t("vela.sidebar.deleteTask")
        }
        destructive
        busy={busy}
        onCancel={() => setDeleteOpen(false)}
        onConfirm={() => void submitDelete()}
      />
    </Sidebar>
  );
}
