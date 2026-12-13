import { useEffect, useMemo, useRef, useState } from "react";
import type { Project, Session } from "@vela/shared";
import { Blocks, Loader2, MessageCirclePlus, Settings } from "lucide-react";
import { useVelaStore } from "../store/StoreProvider.js";
import { useAddProject } from "../lib/useAddProject.js";
import {
  isPrimaryModifier,
  matchesShortcut,
} from "../lib/keyboardShortcuts.js";
import { Sidebar, SidebarDragRegion } from "./Sidebar.js";
import { SidebarTaskRow } from "./SidebarTaskRow.js";
import { EmptyProjects } from "./sidebar/SidebarParts.js";
import { PluginStoreDialog } from "./sidebar/PluginStoreDialog.js";
import { SidebarSessionViews } from "./sidebar/SidebarSessionViews.js";
import {
  ProjectContextItems,
  TaskContextItems,
} from "./sidebar/SidebarContextMenus.js";
import { ScrollFadeViewport } from "./ui/scroll-fade-viewport.js";
import { ProjectSidebarHeader } from "./sidebar/ProjectSidebarHeader.js";
import { ContextMenu, type ContextMenuPoint } from "./ui/context-menu.js";
import { SidebarRenameDeleteDialogs, type SidebarDeleteTarget, type SidebarRenameTarget } from "./sidebar/SidebarRenameDeleteDialogs.js";
import {
  formatSidebarRelativeTime,
  sidebarTimelineHeadings,
} from "../lib/sidebarTimeline.js";
import { compareSessionListItemsWithRunningFirst } from "../lib/taskListOrdering.js";
import { useRowArchiveConfirm } from "../lib/useRowArchiveConfirm.js";
import {
  readProjectExpanded,
  readProjectSidebarView,
  writeAllProjectsExpanded,
  writeProjectExpanded,
  writeProjectSidebarView,
  type ProjectSidebarView,
} from "../lib/sidebarPreferences.js";
import { t } from "../i18n/messages.js";

type ContextTarget =
  | { kind: "task"; session: Session; point: ContextMenuPoint }
  | { kind: "project"; project: Project; point: ContextMenuPoint };

type RenameTarget = SidebarRenameTarget;
type DeleteTarget = SidebarDeleteTarget;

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
  onOpenCommandCenter,
  shortcutsEnabled = true,
}: {
  onOpenSettings(): void;
  onToggleSidebar?(): void;
  /** Ctrl/Cmd+K 与列表头搜索按钮：命令中心由 Workbench 持有（跨面板）。 */
  onOpenCommandCenter?(): void;
  /** 设置页覆盖工作区时关闭全局快捷键，避免 Ctrl+K 同时打开两个搜索框。 */
  shortcutsEnabled?: boolean;
}) {
  const projects = useVelaStore((state) => state.projects);
  const sessions = useVelaStore((state) => state.sessions);
  const activeProjectId = useVelaStore((state) => state.activeProjectId);
  const activeSessionId = useVelaStore((state) => state.activeSessionId);
  const loadingSessions = useVelaStore((state) => state.loadingSessions);
  const approvalInbox = useVelaStore((state) => state.approvalInbox);
  const highlightedSession = useVelaStore((state) => state.highlightedSession);
  const selectApproval = useVelaStore((state) => state.selectApproval);

  const selectSession = useVelaStore((state) => state.selectSession);
  const startNewTask = useVelaStore((state) => state.startNewTask);
  const updateProject = useVelaStore((state) => state.updateProject);
  const removeProject = useVelaStore((state) => state.removeProject);
  const patchSession = useVelaStore((state) => state.patchSession);
  const removeSession = useVelaStore((state) => state.removeSession);

  const { adding, addProject: handleAddProject } = useAddProject();
  const [pluginStoreOpen, setPluginStoreOpen] = useState(false);
  const [view, setView] = useState<ProjectSidebarView>(readProjectSidebarView);
  // 任务列表分页（照 ZCode `ProjectTaskRows` 的 pageSize 逻辑）：
  // timeline/unread 每页 20 累增，pinned 视图前 20 与全量间切换。
  // 状态住宿主、视图只渲染；切视图不重置（ZCode 按 kind 独立 state，
  // 这里单值亦可表达，因为同一时刻只有一个视图在渲染）。
  const [listLimit, setListLimit] = useState(20);
  const [pinnedShowAll, setPinnedShowAll] = useState(false);
  const [expanded, setExpanded] =
    useState<Record<string, boolean>>(readProjectExpanded);
  const [contextTarget, setContextTarget] = useState<ContextTarget | null>(
    null,
  );
  // 内容与开合分开：关闭时保留最后一份菜单内容，退出动画才不会闪成空框。
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<RenameTarget | null>(null);
  const [renameOpen, setRenameOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  /**
   * 行内归档确认（ZCode `TaskList.pendingArchiveTaskId` 同语义）：
   * 第一次点归档只进入确认态，第二次点才真正归档。取消出口在 hook 内
   * （Escape / 行外 pointerdown），鼠标移出不取消。
   */
  const rowArchive = useRowArchiveConfirm({
    onSubmit: (sessionId) => patchSession({ sessionId, archived: true }),
  });

  // 排序口径照 ZCode `compareProjectTaskRows`：timeline/unread 是纯时间序
  // （`compareTaskListItemsByTime`），projects/pinned 是运行优先两层序
  // （`compareZCodeTaskListItems`）。宿主一次备好两套投影，视图只切片分页，
  // 不在渲染时重排（headings 按 timeline 投影与可见行同序生成）。
  const sortedSessions = useMemo(
    () => [...sessions].sort(compareSessionListItemsWithRunningFirst),
    [sessions],
  );
  const timelineSessions = useMemo(
    () =>
      [...sessions].sort(
        (left, right) =>
          right.updatedAt - left.updatedAt ||
          right.createdAt - left.createdAt ||
          right.id.localeCompare(left.id),
      ),
    [sessions],
  );
  const headings = useMemo(
    () =>
      sidebarTimelineHeadings(
        timelineSessions.map((session) => session.updatedAt),
        Date.now(),
      ),
    [timelineSessions],
  );
  const sessionsByProject = useMemo(() => {
    const map = new Map<string, Session[]>(
      projects.map((project) => [project.id, []]),
    );
    for (const session of sortedSessions)
      map.get(session.projectId)?.push(session);
    return map;
  }, [projects, sortedSessions]);
  // 未读视图同为 chronological：纯 updatedAt 时间序（ZCode `selectProjectRows`
  // 的 unread 分支），不是按 unreadAt 排；行内蓝点仍读 unreadAt 本身。
  // 归档会话已被 store 移出列表，这里不再重复过滤（与 ZCode selectProjectRows
  // 的 `!task.archived` 在 Vela 数据侧等价）。
  const unreadSessions = useMemo(
    () => timelineSessions.filter((session) => session.unreadAt !== null),
    [timelineSessions],
  );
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

  // Ctrl/Cmd+N 新建任务。Ctrl/Cmd+K 由 Workbench 统一处理：命令中心是
  // 应用级模态（ZCode `CommandCenterDialog` 挂在 App 上），侧栏收起时
  // 也必须能打开，所以快捷键不能只挂在侧栏里。
  useEffect(() => {
    if (!shortcutsEnabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.shiftKey || event.altKey || !isPrimaryModifier(event)) return;
      if (!matchesShortcut(event, "KeyN")) return;
      event.preventDefault();
      if (activeProjectId) void startNewTask();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeProjectId, startNewTask, shortcutsEnabled]);

  function changeView(next: ProjectSidebarView): void {
    if (next === view) return;
    setView(next);
    // 分页回到首屏（ZCode 按 kind 独立 state，切视图不续上次 limit）。
    setListLimit(20);
    setPinnedShowAll(false);
    writeProjectSidebarView(next);
  }

  function isProjectExpanded(projectId: string): boolean {
    return expanded[projectId] !== false;
  }

  // ZCode `hasExpandedProjects`（index.tsx:182）：只要有一个项目还展开着，
  // 按钮就表示「全部折叠」；全部收起后才变「全部展开」。
  const hasExpandedProjects = projects.some((project) =>
    isProjectExpanded(project.id),
  );

  function toggleAllProjects(): void {
    const nextExpanded = !hasExpandedProjects;
    setExpanded(
      writeAllProjectsExpanded(
        projects.map((project) => project.id),
        nextExpanded,
      ),
    );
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
    rowArchive.cancel();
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
    const pendingForSession =
      approvalInbox?.requests.filter(
        (request) => request.sessionId === session.id,
      ) ?? [];
    return (
      <SidebarTaskRow
        key={
          highlightedSession?.sessionId === session.id
            ? `${session.id}:${highlightedSession.nonce}`
            : session.id
        }
        title={sessionTitle(session)}
        highlighted={highlightedSession?.sessionId === session.id}
        workspaceLabel={workspaceLabel}
        timeLabel={formatSidebarRelativeTime(session.updatedAt)}
        variant={variant}
        active={session.id === activeSessionId}
        pinned={session.pinned}
        onTogglePin={() =>
          void patchSession({ sessionId: session.id, pinned: !session.pinned })
        }
        attentionBadge={
          pendingForSession.length > 0
            ? {
                count: pendingForSession.length,
                onOpen: () =>
                  void selectApproval(
                    session.id,
                    pendingForSession[0]!.interactionId,
                  ),
              }
            : undefined
        }
        status={
          sessionPhase === "error"
            ? "error"
            : session.unreadAt !== null
              ? "unread"
              : sessionPhase === "running" || sessionPhase === "prewarming"
                ? "loading"
                : "none"
        }
        archiveConfirming={rowArchive.confirmingId === session.id}
        archiveDisabledReason={
          sessionPhase === "running" || sessionPhase === "prewarming"
            ? t("taskList.archiveBlockedWhileRunning")
            : undefined
        }
        onClick={() => void selectSession(session.id)}
        onDoubleClick={() => {
          setRenameTarget({
            kind: "task",
            id: session.id,
            value: sessionTitle(session),
          });
          setRenameOpen(true);
        }}
        onContextMenu={(event) => openTaskContext(session, event)}
        onArchive={() => rowArchive.requestConfirm(session.id)}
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
        {/* 「添加项目」不是导航行：照 ZCode 放进项目分区标题的 action（见下方分区头），
            导航块只剩新建任务 + 插件市场（自动化子系统一期无，据实裁剪）。 */}
        <button
          type="button"
          aria-pressed={pluginStoreOpen}
          data-testid="plugin-store-sidebar-open"
          onClick={() => setPluginStoreOpen(true)}
          className="inline-flex h-8 w-full shrink-0 cursor-pointer items-center gap-2 overflow-hidden rounded-lg px-2.5 text-left text-[var(--color-foreground)] transition-colors hover:bg-[var(--color-surface-hover)]"
        >
          <Blocks className="size-4 shrink-0" strokeWidth={1.8} />
          <span className="min-w-0 truncate text-ui-base">
            {t("workspace.openPluginsSettings")}
          </span>
        </button>
        <PluginStoreDialog
          open={pluginStoreOpen}
          workspacePath={
            projects.find((project) => project.id === activeProjectId)
              ?.rootPath ?? null
          }
          onClose={() => setPluginStoreOpen(false)}
        />
      </div>

      <div className="flex min-h-0 flex-1 flex-col border-t border-[var(--color-border)]/50 pt-3">
        <ProjectSidebarHeader
          view={view}
          onChangeView={changeView}
          loadingSessions={loadingSessions}
          onOpenSearch={() => onOpenCommandCenter?.()}
        />
        {/* 加载提示行（照 ZCode `TaskListLoadingHint`）：转圈 + 文案在列表流内，
            不是只有列表头一个小转圈、列表主体还显示旧内容的含糊态。 */}
        {loadingSessions ? (
          <div
            role="status"
            className="flex items-center gap-2 px-4 pb-1.5 text-ui-sm text-[var(--color-foreground-subtlest)]"
          >
            <Loader2 className="size-3.5 animate-spin" strokeWidth={1.8} />
            <span>{t("common.loading")}</span>
          </div>
        ) : null}

        <div className="flex min-h-0 flex-1 flex-col">
          {projects.length === 0 ? (
            <EmptyProjects
              onAdd={() => void handleAddProject()}
              adding={adding}
            />
          ) : (
            <div key={view} className="flex min-h-0 flex-1 flex-col">
              {/* 边缘渐隐照 ZCode `ScrollFadeViewport`：内容比视口长时
                  首尾 24px 才显示渐变，短列表不受影响。
                  滚动条 reveal 作用域标记必须落到滚动容器本体（ZCode 把
                  `data-project-sidebar-panel` 挂在 navigation 容器上，变量链
                  向下覆盖真实滚动节点）：只挂外层宽度容器时内层滚动条吃不到
                  透明规则，会常显实色宽条（红色诊断实测修正，见 e5cc8e1）。 */}
              <ScrollFadeViewport
                data-project-sidebar-panel=""
                className="overflow-x-hidden pb-3"
              >
                <SidebarSessionViews
                  view={view}
                  projects={projects}
                  sessionsByProject={sessionsByProject}
                  timelineSessions={timelineSessions}
                  unreadSessions={unreadSessions}
                  headings={headings}
                  projectNames={projectNames}
                  isProjectExpanded={isProjectExpanded}
                  onToggleProject={toggleProject}
                  onProjectContextMenu={openProjectContext}
                  onCreateTaskInProject={(projectId) =>
                    void createTaskInProject(projectId)
                  }
                  onOpenProjectMenu={openProjectMenu}
                  onAddProject={() => void handleAddProject()}
                  addingProject={adding}
                  onToggleAllProjects={toggleAllProjects}
                  hasExpandedProjects={hasExpandedProjects}
                  listLimit={listLimit}
                  onShowMore={() => setListLimit((n) => n + 20)}
                  pinnedShowAll={pinnedShowAll}
                  onTogglePinnedShowAll={() => setPinnedShowAll((v) => !v)}
                  renderSessionRow={renderSessionRow}
                />
              </ScrollFadeViewport>
            </div>
          )}
        </div>
      </div>

      {/* 对齐 ZCode WorkspaceSidebarFooter：ZCode 这里是账号区，Vela 无账号体系，放 Settings。 */}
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
            onTogglePin={() => {
              closeContextMenu();
              void patchSession({
                sessionId: contextTarget.session.id,
                pinned: !contextTarget.session.pinned,
              });
            }}
            onArchive={() => void archiveTask(contextTarget.session)}
            onMarkUnread={() => {
              closeContextMenu();
              void patchSession({
                sessionId: contextTarget.session.id,
                unread: true,
              });
            }}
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

      {/* 重命名/删除确认框在 SidebarRenameDeleteDialogs（拆分守行数）。 */}
      <SidebarRenameDeleteDialogs
        renameOpen={renameOpen}
        renameTarget={renameTarget}
        busy={busy}
        onRenameCancel={() => setRenameOpen(false)}
        onRenameConfirm={(value) => void submitRename(value)}
        deleteOpen={deleteOpen}
        deleteTarget={deleteTarget}
        onDeleteCancel={() => setDeleteOpen(false)}
        onDeleteConfirm={() => void submitDelete()}
      />
    </Sidebar>
  );
}
