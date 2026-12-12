import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "../lib/cn.js";
import {
  isPrimaryModifier,
  isShortcutEventNoise,
  matchesShortcut,
} from "../lib/keyboardShortcuts.js";
import { useSessionErrorBanner } from "../lib/useSessionErrorBanner.js";
import { createPortal } from "react-dom";
import { usePanelRef } from "react-resizable-panels";
import { useDismissOnApprovalNavigation, useVelaStore } from "../store/StoreProvider.js";
import { ProjectSidebar } from "./ProjectSidebar.js";
import { ConversationTimeline } from "./ConversationTimeline.js";
import { Composer } from "./Composer.js";
import { PermissionBar } from "./PermissionBar.js";
import { ConversationPlanCapsule } from "./ConversationPlanCapsule.js";
import { ConversationActivityCapsule } from "./ConversationActivityCapsule.js";
import { ConversationGitCapsule } from "./ConversationGitCapsule.js";
import { ComposerStatusRow } from "./ComposerStatusRow.js";
import { ConversationQueuePanel } from "./ConversationQueuePanel.js";
import { ConversationGoalCapsule } from "./ConversationGoalCapsule.js";
import { ScopedErrorBoundary } from "./ErrorBoundary.js";
import { SessionErrorBanner } from "./SessionErrorBanner.js";
import { SettingsPage } from "./settings/SettingsPage.js";
import { CloudModelSetupEntry } from "./settings/CloudModelSetup.js";
import { WorkspaceTerminalPanel } from "./WorkspaceTerminalPanel.js";
import { DraftGreeting } from "./DraftGreeting.js";
import { WorkspaceSidePane } from "./WorkspaceSidePane.js";
import { useSidePaneTabs } from "./useSidePaneTabs.js";
import type { OpenSubagentSideTabRequest } from "../lib/sidePaneTabs.js";
import { WorkspaceHeader, ErrorBanner, NoProjectSelected } from "./WorkspaceHeader.js";
import { SessionLoadErrorPanel } from "./SessionLoadErrorPanel.js";
import { CommandCenterDialog } from "./CommandCenterDialog.js";
import { useCommandCenter } from "../commandCenter/useCommandCenter.js";
import {
  ResizablePanel,
  ResizablePanelGroup,
  WorkspaceResizeHandle,
} from "./ui/resizable.js";
import { useSettingsOverlay } from "../lib/useSettingsOverlay.js";
import { useScrollbarReveal } from "../lib/useScrollbarReveal.js";
import { useAnimatedPanel } from "../lib/useAnimatedPanel.js";
import { useSidebarResize } from "./useSidebarResize.js";
import { hasOlderRows } from "../store/projection.js";
import { t } from "../i18n/messages.js";
import { Button } from "./ui/button.js";
import { AgentPresentationProvider } from "./workflow/AgentPresentationProvider.js";

/**
 * 工作台外壳。
 *
 * 布局照 ZCode `docs/design/workspace-independent-panels.md`：
 *
 *   sidebar │ conversation frame │ 3px │ side pane frame
 *           │ ├ WorkspaceHeader │     │ ├ Side Header (tab bar)
 *           │ └ conversation    │     │ └ file manager
 *           │ 4px handle        │     │
 *           │ terminal frame    │     │
 *
 * 每个 frame 自己有 `bg-background`、1px 弱边框、平台圆角与 `shadow-xs`；
 * 窗口根背景是 `background-win-alt`，靠这层色差形成「独立面板」而不是一整块白板。
 * 窗控在 Side Pane 打开时归属 Side Header，关闭时回到 WorkspaceHeader。
 */
export function Workbench() {
  const connected = useVelaStore((state) => state.connected);
  const errorMessage = useVelaStore((state) => state.errorMessage);
  const clearError = useVelaStore((state) => state.clearError);
  const expiredNotice = errorMessage === t("approval.ended") && typeof document !== "undefined";
  const activeSessionId = useVelaStore((state) => state.activeSessionId);
  const activeProjectId = useVelaStore((state) => state.activeProjectId);
  const projects = useVelaStore((state) => state.projects);
  const sessions = useVelaStore((state) => state.sessions);
  const rows = useVelaStore((state) => state.rows);
  const control = useVelaStore((state) => state.control);
  const pendingInteractions = useVelaStore((state) => state.pendingInteractions);
  const meta = useVelaStore((state) => state.meta);
  const sessionLoading = useVelaStore((state) => state.sessionLoading);
  const sessionLoadError = useVelaStore((state) => state.sessionLoadError);
  const retrySessionSubscription = useVelaStore(
    (state) => state.retrySessionSubscription,
  );
  const firstRowId = useVelaStore((state) => state.firstRowId);
  const loadingOlder = useVelaStore((state) => state.loadingOlder);
  const loadOlder = useVelaStore((state) => state.loadOlder);
  const selectSession = useVelaStore((state) => state.selectSession);
  const highlightSession = useVelaStore((state) => state.highlightSession);
  // 快照尾部窗口之上还有更早历史（ZCode hasOlderRows 的 firstRowId 判定）。
  const hasOlder = hasOlderRows(rows, firstRowId);
  // 子智能体投影：活动胶囊与右侧 tab 回收共用（ZCode SessionPane 取
  // `snapshot.subagents` 后同时喂给状态面板与 tab 同步）。
  const subagents = useVelaStore((state) => state.subagents);
  const goal = useVelaStore((state) => state.goal);

  // 设置页：打开态、目标分区与退出动画（ZCode `settingsOpen` +
  // `pendingSettingsPluginIntent`；presence 含 100ms 淡出，直接卸载会"啪"地消失）。
  const settings = useSettingsOverlay();
  const { openSettings, openSettingsAt } = settings;
  const settingsPresence = settings.presence;
  const settingsOpen = settings.open;
  const [terminalOpen, setTerminalOpen] = useState(false);
  /**
   * 终端首次打开后保持挂载：ZCode `AnimatedTerminalPanel` 收起只隐藏，
   * 不 dispose PTY。Vela 旧实现用 `terminalOpen ? <TerminalPane/> : null`，
   * 收起再打开会拿到新 shell，正在跑的长命令被杀。
   */
  const [terminalRendered, setTerminalRendered] = useState(false);
  /**
   * 侧边面板多标签页：状态与动作都由 useSidePaneTabs 唯一持有
   * （ZCode 同职责放 `useAppPanels`）。首个 files tab 在首次打开面板时创建，
   * 避免一进应用就出现一个空面板。
   */
  const sidePane = useSidePaneTabs(activeProjectId, subagents);
  const terminalPanelRef = usePanelRef();
  const sidePanePanelRef = usePanelRef();

  // 侧栏宽度 / 折叠 / 拖拽（状态机在 useSidebarResize，Workbench 触到行数上限）。
  const {
    sidebarWidth,
    sidebarCollapsed,
    sidebarResizing,
    toggleSidebar,
    startSidebarResize,
    moveSidebarResize,
    endSidebarResize,
  } = useSidebarResize();

  // 命令中心（ZCode `CommandCenterDialog` 挂在 App 上）：应用级模态，
  // Ctrl/Cmd+K、侧栏列表头搜索按钮与 `>` 前缀都走同一个实例。
  // 打开态、命令表与「最近变更」数据源由 useCommandCenter 唯一持有。
  // 注意它依赖 activeProject（下方推导），因此调用点在 activeProject 之后。

  // 会话错误横幅：投影事实 + 指纹抑制（状态在 useSessionErrorBanner）。
  const { bannerError, dismissBannerError } = useSessionErrorBanner({
    sessionId: activeSessionId,
    lastError: control.lastError,
    sessionLoading,
  });

  // Ctrl/Cmd+B 与 ZCode 的 toggleSidebar 快捷键一致；Ctrl/Cmd+K 打开命令中心。
  // （命令中心实例在下方推导，effect 依赖它的 open/setOpen，故紧随其后。）

  const activeProject =
    projects.find((project) => project.id === activeProjectId) ?? null;

  const commandCenter = useCommandCenter({
    isSidebarVisible: !sidebarCollapsed,
    supportsTerminal: activeProject !== null,
    onOpenSettings: openSettingsAt,
    onToggleSidebar: toggleSidebar,
    onToggleTerminal: () => setTerminalOpen((open) => !open),
    onOpenTerminalTab: () => setTerminalOpen(true),
  });
  useDismissOnApprovalNavigation(settings.open, settings.closeSettings);
  useDismissOnApprovalNavigation(commandCenter.open, () => commandCenter.setOpen(false));

  // Ctrl/Cmd+B 与 ZCode 的 toggleSidebar 快捷键一致；Ctrl/Cmd+K 与
  // Ctrl/Cmd+Shift+P 是命令中心 toggle（照 ZCode `SHORTCUT_COMMANDS`
  // 的 `openCommandCenter` 双绑定 + `handleOpenQuickPick` 的取反）。
  // Ctrl/Cmd+, 打开设置（照 ZCode 系统惯例 `App.tsx` openSettings 注释）。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      // 设置页覆盖整个工作区时，侧栏不可见也不应被快捷键改动；
      // 设置页自己把 Ctrl/Cmd+K 用于设置内搜索。
      if (isShortcutEventNoise(event)) return;
      if (event.altKey || !isPrimaryModifier(event)) return;
      if (!event.shiftKey && matchesShortcut(event, "Comma")) {
        event.preventDefault();
        if (!settingsOpen) openSettings();
        return;
      }
      if (settingsOpen) return;
      if (!event.shiftKey && matchesShortcut(event, "KeyB")) {
        event.preventDefault();
        toggleSidebar();
        return;
      }
      if (
        (!event.shiftKey && matchesShortcut(event, "KeyK")) ||
        (event.shiftKey && matchesShortcut(event, "KeyP"))
      ) {
        event.preventDefault();
        commandCenter.toggleCommandCenter();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [commandCenter, openSettings, settingsOpen, toggleSidebar]);

  const activeSession =
    sessions.find((session) => session.id === activeSessionId) ?? null;
  // `titleSource === "default"` 表示标题尚未生成：即使旧库里残留英文
  // 默认标题，也按 ZCode 的 untitled 文案展示。
  const headerTitle = activeSession
    ? meta.titleSource === "default"
      ? t("workspace.untitled")
      : meta.title?.trim() || activeSession.title || t("workspace.untitled")
    : (activeProject?.name ?? "Vela");

  // 原因/修复依据（ZCode `m5-composer-parity.md`「首发 promotion 的 composer
  // 连续性」）：草稿态与会话态共用同一个 Composer 实例与 textarea DOM，只通过
  // 布局切换摆位。旧实现在草稿 hero 与会话 dock 各放一份 <Composer>，首发
  // 卸载重建导致输入框位置跳变、内部状态丢失，表现为卡顿。
  const draftEmptyState = activeProject ? <DraftGreeting /> : <NoProjectSelected />;
  // ZCode `centeredEmptyLayout = isDraft && renderUnitCount === 0`：居中只属于草稿页。
  // 已有会话快照未到时画空时间线（非旧内容、非骨架转圈、非居中 composer）——
  // 旧实现只看 rows.length，切会话清投影后会闪一帧草稿居中布局再跳回底部，
  // 用户感知是「切过去先回欢迎页、再蹦回来」（修复3）。
  const centeredEmptyLayout = activeSessionId === null && rows.length === 0;

  // 终端/侧边面板开关走宽度过渡（照 ZCode useAnimatedResizablePanel）：
  // 只在 open 变化时临时加 flex-grow 过渡，拖拽/resize 不触发，主区宽度平滑动画。
  const terminalPanelElementRef = useAnimatedPanel(terminalPanelRef, terminalOpen);
  const sidePanePanelElementRef = useAnimatedPanel(sidePanePanelRef, sidePane.open);

  // 新建任务时收起侧边面板（照 ZCode `setIsSidePaneCollapsed(true)`）：
  // 草稿页不需要旧任务的文件/子会话 tab 占位；tab 状态保留，切回任务仍在。
  const sidePaneCollapseRequestVersion = useVelaStore(
    (state) => state.sidePaneCollapseRequestVersion,
  );
  const sidePaneCollapseSeenRef = useRef(sidePaneCollapseRequestVersion);
  useEffect(() => {
    if (sidePaneCollapseRequestVersion === sidePaneCollapseSeenRef.current) return;
    sidePaneCollapseSeenRef.current = sidePaneCollapseRequestVersion;
    sidePane.setOpen(false);
  }, [sidePaneCollapseRequestVersion, sidePane.setOpen]);

  // 终端首次打开后保持挂载（见 terminalRendered 的注释），
  // 切换项目时收起并卸载：旧 shell 属于旧工作目录。
  useEffect(() => {
    if (terminalOpen && activeProjectId) setTerminalRendered(true);
  }, [terminalOpen, activeProjectId]);
  useEffect(() => {
    setTerminalOpen(false);
    setTerminalRendered(false);
  }, [activeProjectId]);

  // 文件变更卡 → 右侧预览联动（ZCode openCodeViewerSidePane 同职责：
  // 消息区只抛"打开这个文件"的意图，由面板层展开 side pane 并选中预览）。
  // 审查（diff）带轮内 before/after 快照；开源文件不带，走全文预览。
  const openFilePreview = useCallback(
    (
      relativePath: string,
      previewPatch?: { beforeContent: string | null; afterContent: string | null } | null,
    ) => {
      if (!activeProject) return;
      sidePane.openFile(relativePath, previewPatch ?? null);
    },
    [activeProject, sidePane],
  );

  // Agent/Task 行 → 子会话只读 tab（ZCode agentSummaryAction 同职责：
  // 父对话只留摘要，完整 child timeline 从右侧面板看）。
  const openChildSession = useCallback(
    (request: OpenSubagentSideTabRequest) => {
      const child = sessions.find((session) => session.id === request.childSessionId);
      sidePane.openSession(
        request.childSessionId,
        request.title || child?.title?.trim() || t("chat.toolCall.agent.launched"),
        request.subagentType.trim() || "general-purpose",
      );
    },
    [sessions, sidePane],
  );

  // 滚动条自动显隐（ZCode WorkspaceShellLayout 的 reveal effect 同职责）：
  // 侧栏 / 对话框 / 右侧面板内的滚动条默认透明，滚动/悬停才显色。
  const shellRef = useRef<HTMLDivElement>(null);
  useScrollbarReveal(shellRef);

  return (
    <AgentPresentationProvider workspacePath={activeProject?.rootPath ?? null}>
    <div
      ref={shellRef}
      className="flex h-full w-full overflow-hidden bg-[var(--color-background-win-alt)] animate-in fade-in-0 duration-200 motion-reduce:animate-none"
    >
      {expiredNotice && createPortal(
        <div role="status" className="fixed right-4 top-10 z-[100] max-w-sm overflow-hidden rounded-lg shadow-md">
          <ErrorBanner message={errorMessage} onDismiss={clearError} />
        </div>, document.body,
      )}
      {/* 侧栏宽度过渡：展开/收起 200ms，拖动期关过渡，折叠保持挂载。 */}
      <div
        data-project-sidebar-panel=""
        className={cn(
          "relative flex flex-none overflow-hidden opacity-100 transition-[width,opacity] duration-200 ease-out motion-reduce:transition-none",
          sidebarCollapsed && "pointer-events-none opacity-0",
          sidebarResizing && "transition-none",
        )}
        style={{
          // 收起保留外沿留白（同 frame 外壳；ZCode collapsedSidebarWidthPx 同语义）。
          width: sidebarCollapsed ? "var(--workspace-outer-gap)" : sidebarWidth,
          maxWidth: "50%",
        }}
      >
        <ScopedErrorBoundary
          scope="workspace-sidebar"
          resetKeys={[activeProjectId]}
          variant="panel"
          className="h-full"
        >
          <ProjectSidebar
            onOpenSettings={openSettings}
            onToggleSidebar={toggleSidebar}
            onOpenCommandCenter={commandCenter.openCommandCenter}
            shortcutsEnabled={!settingsOpen}
          />
        </ScopedErrorBoundary>
      </div>

      {!sidebarCollapsed ? (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t("vela.sidebar.collapse")}
          onPointerDown={startSidebarResize}
          onPointerMove={moveSidebarResize}
          onPointerUp={endSidebarResize}
          onPointerCancel={endSidebarResize}
          onDoubleClick={toggleSidebar}
          className="relative z-20 -ml-px w-[3px] flex-none cursor-col-resize bg-transparent transition-colors hover:bg-[var(--color-border)]"
        />
      ) : null}

      <div className="flex min-w-0 flex-1 flex-col pr-[var(--workspace-outer-gap)] pb-[var(--workspace-outer-gap)]">
        {/* Windows/Linux 顶部拖拽留白：与 ZCode 的 6px 外沿一致。 */}
        <div className="h-[var(--workspace-outer-gap)] flex-none app-drag" />

        <ResizablePanelGroup
          orientation="horizontal"
          layoutId="workspace-frames"
          panelIds={["conversation-column", "files"]}
          className="min-h-0 flex-1"
        >
          <ResizablePanel
            id="conversation-column"
            minSize="360px"
            className="min-w-0"
          >
            <ResizablePanelGroup
              orientation="vertical"
              layoutId="workspace-conversation-column-layout"
              panelIds={["conversation", "terminal"]}
              className="h-full min-h-0"
            >
              <ResizablePanel
                id="conversation"
                minSize="35%"
                className="min-h-0"
              >
                <section className="@container/conversation relative flex h-full min-h-0 flex-col overflow-hidden rounded-[var(--workspace-panel-radius)] border-[0.5px] border-[var(--color-border)] bg-[var(--color-background)] shadow-xs">
                  <ScopedErrorBoundary
                    scope="workspace-header"
                    resetKeys={[activeProjectId, activeSessionId]}
                    variant="compact"
                    className="border-b"
                  >
                    <WorkspaceHeader
                      title={headerTitle}
                      sessionId={activeSessionId}
                      workspacePath={activeProject?.rootPath ?? null}
                      hasStartedTask={activeSessionId !== null}
                      connected={connected}
                      sidebarCollapsed={sidebarCollapsed}
                      onToggleSidebar={toggleSidebar}
                      terminalOpen={terminalOpen}
                      onToggleTerminal={
                        activeProject
                          ? () => setTerminalOpen((open) => !open)
                          : undefined
                      }
                      sidePaneOpen={sidePane.open}
                      onToggleSidePane={
                        activeProject ? sidePane.toggle : undefined
                      }
                    />
                  </ScopedErrorBoundary>

                  <CloudModelSetupEntry firstRun />
                  {errorMessage && !expiredNotice ? (
                    <ErrorBanner
                      message={errorMessage}
                      onDismiss={clearError}
                    />
                  ) : null}

                  {/* 对齐 ZCode：chat 内容区（含 bottom dock 的 composer）整块隔离，
                      崩溃只替换这块面板，侧栏/终端/设置仍可用。 */}
                  <ScopedErrorBoundary
                    scope="workspace-chat"
                    resetKeys={[activeProjectId, activeSessionId]}
                    variant="panel"
                    className="h-full"
                  >
                    <div className="flex min-h-0 flex-1 flex-col">
                      {sessionLoadError ? (
                        // 对齐 ZCode `SessionSubscriptionErrorPanel`：错误面板替换
                        // 时间线与它的底部输入区，重试是唯一动作。
                        <SessionLoadErrorPanel
                          message={sessionLoadError}
                          onRetry={() => void retrySessionSubscription()}
                        />
                      ) : (
                        // 草稿与会话共用同一个 Timeline + 同一个 Composer 实例
                        // （ZCode m5-composer-parity）：只切 centeredEmptyLayout 摆位，
                        // 不再在两套 JSX 之间卸载重建输入框。
                        <ConversationTimeline
                          rows={rows}
                          sessionId={activeSessionId}
                          workspacePath={activeProject?.rootPath ?? null}
                          running={control.phase === "running"}
                          waitingForPermission={pendingInteractions.length > 0}
                          hasOlder={hasOlder}
                          loadingOlder={loadingOlder}
                          centeredEmptyLayout={centeredEmptyLayout}
                          onLoadOlder={() => void loadOlder()}
                          onOpenFilePreview={openFilePreview}
                          onOpenChildSession={openChildSession}
                          emptyState={centeredEmptyLayout ? draftEmptyState : null}
                          bottomDock={
                            <>
                              {!centeredEmptyLayout ? (
                                <ComposerStatusRow>
                                  {/* 胶囊顺序照 ZCode ConversationStatusPanel：
                                      goal → todo → git → activity。 */}
                                  <ConversationGoalCapsule />
                                  <ConversationPlanCapsule />
                                  <ConversationGitCapsule
                                    onOpenFilePreview={openFilePreview}
                                  />
                                  <ConversationActivityCapsule
                                    onOpenChildSession={openChildSession}
                                  />
                                </ComposerStatusRow>
                              ) : null}
                              <PermissionBar />
                              {!centeredEmptyLayout ? <ConversationQueuePanel /> : null}
                              {!centeredEmptyLayout && bannerError ? (
                                <div className="mx-auto mb-3 w-full max-w-6xl px-2">
                                  <SessionErrorBanner
                                    error={bannerError.error}
                                    onDismiss={dismissBannerError}
                                  />
                                </div>
                              ) : null}
                              <Composer
                                key="composer"
                                className="w-full"
                                contentClassName={centeredEmptyLayout ? "max-w-2xl" : undefined}
                                draftHeader={centeredEmptyLayout}
                                onOpenSettings={openSettings}
                              />
                            </>
                          }
                        />
                      )}
                    </div>
                  </ScopedErrorBoundary>
                </section>
              </ResizablePanel>

              <WorkspaceResizeHandle
                className={terminalOpen ? undefined : "hidden"}
              />

              <ResizablePanel
                id="terminal"
                elementRef={terminalPanelElementRef}
                panelRef={terminalPanelRef}
                collapsible
                collapsedSize="0px"
                defaultSize="28%"
                minSize="120px"
                className="min-h-0"
                // 持久化布局可能在 mount 后异步回填（useDefaultLayout），
                // 覆盖掉上面的 collapse effect。面板尺寸真正落地时再校正一次，
                // 保证「React 状态是可见性唯一所有者」。
                onResize={() => {
                  const panel = terminalPanelRef.current;
                  if (!panel) return;
                  if (!terminalOpen && !panel.isCollapsed()) panel.collapse();
                  if (terminalOpen && panel.isCollapsed()) panel.expand();
                }}
              >
                {(terminalRendered || terminalOpen) && activeProject ? (
                  <WorkspaceTerminalPanel
                    projectRootPath={activeProject.rootPath}
                    open={terminalOpen}
                    onClose={() => setTerminalOpen(false)}
                  />
                ) : null}
              </ResizablePanel>
            </ResizablePanelGroup>
          </ResizablePanel>

          <WorkspaceResizeHandle
            className={
              sidePane.open && activeProject
                ? "aria-[orientation=vertical]:w-[3px]"
                : "hidden"
            }
          />

          <ResizablePanel
            id="files"
            elementRef={sidePanePanelElementRef}
            panelRef={sidePanePanelRef}
            collapsible
            collapsedSize="0px"
            defaultSize="45%"
            minSize="360px"
            className="min-h-0 min-w-0"
            onResize={() => {
              const panel = sidePanePanelRef.current;
              if (!panel) return;
              if (!sidePane.open && !panel.isCollapsed()) panel.collapse();
              if (sidePane.open && panel.isCollapsed()) panel.expand();
            }}
          >
            {activeProject ? (
              <section
                data-workspace-side-frame=""
                className={cn(
                  "h-full min-h-0 overflow-hidden rounded-[var(--workspace-panel-radius)] border-[0.5px] border-[var(--color-border)] bg-[var(--color-background)] shadow-xs animate-in fade-in-0 duration-150 motion-reduce:animate-none",
                  // 面板折叠由 React 状态唯一决定：持久化布局偶尔会把 panel
                  // 恢复成极窄宽度，内容若继续渲染就会被裁成一条竖排文字。
                  // hidden 只隐藏、不卸载，文件树展开态与预览滚动位置都保留。
                  !sidePane.open && "hidden",
                )}
              >
                {sidePane.state ? (
                  <WorkspaceSidePane
                    state={sidePane.state}
                    rootPath={activeProject.rootPath}
                    workspaceName={activeProject.name}
                    onActivate={sidePane.activate}
                    onClose={sidePane.close}
                    onCloseOthers={sidePane.closeOthers}
                    onCloseAll={sidePane.closeAll}
                    onAdd={sidePane.openLauncher}
                    onOpenFiles={() => sidePane.openFromLauncher("files")}
                    onOpenTerminal={() => sidePane.openFromLauncher("terminal")}
                    onOpenPreview={(relativePath) =>
                      sidePane.patchActiveFilesTab({
                        previewRelativePath: relativePath,
                        // 普通文件打开清掉上一份 diff，避免还挂在已关闭的补丁上。
                        previewPatch: null,
                      })
                    }
                    onClosePreview={() =>
                      sidePane.patchActiveFilesTab({
                        previewRelativePath: null,
                        previewPatch: null,
                      })
                    }
                    onTogglePane={() => sidePane.setOpen(false)}
                  />
                ) : null}
              </section>
            ) : null}
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>

      {settingsPresence.mounted ? (
        <div
          className={cn(
            "fixed inset-0 z-50 duration-150",
            settingsPresence.exiting &&
              "pointer-events-none animate-out fade-out-0 fill-mode-forwards",
          )}
        >
          <SettingsPage
            onBack={settings.closeSettings}
            initialSection={settings.section}
          />
        </div>
      ) : null}

      {/* 命令中心 z-index 高于工作区一切浮层，低于设置页（设置页是整页替换，
          打开时不应被命令中心盖住；快捷键也已屏蔽）。 */}
      <CommandCenterDialog
        open={commandCenter.open}
        onOpenChange={commandCenter.setOpen}
        commands={commandCenter.commands}
        activeSessionId={activeSessionId}
        latestChangedTurnId={commandCenter.latestChangedTurnId}
        onSelectSession={(sessionId) => {
          // 搜索定位高亮（审计 C4）：先选中再写高亮 nonce，侧栏目标行闪 1.2s。
          void selectSession(sessionId);
          highlightSession(sessionId);
        }}
        onOpenFilePreview={openFilePreview}
      />
    </div>
    </AgentPresentationProvider>
  );
}
