import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "../lib/cn.js";
import {
  isPrimaryModifier,
  matchesShortcut,
} from "../lib/keyboardShortcuts.js";
import { createSessionErrorKey } from "../lib/sessionErrorKey.js";
import { LoaderCircle, X } from "lucide-react";
import { usePanelRef } from "react-resizable-panels";
import { useVelaStore } from "../store/StoreProvider.js";
import { ProjectSidebar } from "./ProjectSidebar.js";
import { ConversationTimeline } from "./ConversationTimeline.js";
import { Composer } from "./Composer.js";
import { PermissionBar } from "./PermissionBar.js";
import { ConversationPlanCapsule } from "./ConversationPlanCapsule.js";
import { ConversationQueuePanel } from "./ConversationQueuePanel.js";
import { ScopedErrorBoundary } from "./ErrorBoundary.js";
import { SessionErrorBanner } from "./SessionErrorBanner.js";
import { SettingsPage } from "./settings/SettingsPage.js";
import { TerminalPane } from "./TerminalPane.js";
import { DraftGreeting } from "./DraftGreeting.js";
import {
  WorkspaceSidePane,
  type WorkspaceSidePaneTab,
} from "./WorkspaceSidePane.js";
import {
  WorkspaceHeader,
  ErrorBanner,
  NoProjectSelected,
} from "./WorkspaceHeader.js";
import { SessionLoadErrorPanel } from "./SessionLoadErrorPanel.js";
import {
  ResizablePanel,
  ResizablePanelGroup,
  WorkspaceResizeHandle,
} from "./ui/resizable.js";
import { usePresence } from "../lib/usePresence.js";
import { hasOlderRows } from "../store/projection.js";
import {
  MAX_SIDEBAR_WIDTH_RATIO,
  MIN_SIDEBAR_WIDTH_PX,
  normalizeSidebarWidth,
  readSidebarCollapsed,
  readSidebarWidthPx,
  writeSidebarCollapsed,
  writeSidebarWidthPx,
} from "../lib/sidebarPreferences.js";
import { t } from "../i18n/messages.js";
import { Button } from "./ui/button.js";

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
  const activeSessionId = useVelaStore((state) => state.activeSessionId);
  const activeProjectId = useVelaStore((state) => state.activeProjectId);
  const projects = useVelaStore((state) => state.projects);
  const sessions = useVelaStore((state) => state.sessions);
  const rows = useVelaStore((state) => state.rows);
  const totalCount = useVelaStore((state) => state.totalCount);
  const control = useVelaStore((state) => state.control);
  const pendingInteractions = useVelaStore(
    (state) => state.pendingInteractions,
  );
  const meta = useVelaStore((state) => state.meta);
  const sessionLoading = useVelaStore((state) => state.sessionLoading);
  const sessionLoadError = useVelaStore((state) => state.sessionLoadError);
  const retrySessionSubscription = useVelaStore(
    (state) => state.retrySessionSubscription,
  );
  const firstRowId = useVelaStore((state) => state.firstRowId);
  const loadingOlder = useVelaStore((state) => state.loadingOlder);
  const loadOlder = useVelaStore((state) => state.loadOlder);
  // 快照尾部窗口之上还有更早历史（ZCode hasOlderRows 的 firstRowId 判定）。
  const hasOlder = hasOlderRows(rows, firstRowId);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  // `/settings` 斜杠命令（ZCode AppSlashCommand 同构）：稳定引用，避免每次渲染
  // 让 composer 的斜杠命令列表换身份。
  const openSettings = useCallback(() => setSettingsOpen(true), []);
  /**
   * 终端首次打开后保持挂载：ZCode `AnimatedTerminalPanel` 收起只隐藏，
   * 不 dispose PTY。Vela 旧实现用 `terminalOpen ? <TerminalPane/> : null`，
   * 收起再打开会拿到新 shell，正在跑的长命令被杀。
   */
  const [terminalRendered, setTerminalRendered] = useState(false);
  const [sidePaneOpen, setSidePaneOpen] = useState(false);
  const [sidePaneTab, setSidePaneTab] = useState<WorkspaceSidePaneTab>("files");
  const [previewRelativePath, setPreviewRelativePath] = useState<string | null>(
    null,
  );
  const terminalPanelRef = usePanelRef();
  const sidePanePanelRef = usePanelRef();

  // 侧栏宽度 / 折叠状态：ZCode 用 CSS 变量驱动专用 split，宽度上限 50%。
  const [sidebarWidth, setSidebarWidth] = useState(readSidebarWidthPx);
  const [sidebarCollapsed, setSidebarCollapsed] =
    useState(readSidebarCollapsed);
  const [sidebarResizing, setSidebarResizing] = useState(false);
  const sidebarDragRef = useRef<{ startX: number; startWidth: number } | null>(
    null,
  );

  // 设置页退出也保留一帧：ZCode 的 Dialog 关闭是 100ms 淡出，
  // 直接卸载会让整页设置"啪"地消失。
  const settingsPresence = usePresence(settingsOpen, 150);

  // 会话错误横幅（ZCode SessionPane.composerBanner 的宿主化）：
  // `control.lastError` 是投影事实，关闭只记指纹（最多 20 条），
  // 同一条错误不会在下次 render 被"顶回来"；新错误（at/message/detail 变化）仍展示。
  const [dismissedErrorKeys, setDismissedErrorKeys] = useState<
    readonly string[]
  >([]);
  const bannerError = useMemo(() => {
    // 连接中 control 还不可信（ZCode connecting 态没有快照，不展示错误）。
    if (sessionLoading) return null;
    const lastError = control.lastError;
    if (!lastError) return null;
    const key = createSessionErrorKey(activeSessionId, lastError);
    if (dismissedErrorKeys.includes(key)) return null;
    return { error: lastError, key };
  }, [activeSessionId, control.lastError, dismissedErrorKeys, sessionLoading]);
  const dismissBannerError = useCallback(() => {
    if (!bannerError) return;
    const key = bannerError.key;
    setDismissedErrorKeys((keys) =>
      keys.includes(key) ? keys : [...keys.slice(-19), key],
    );
  }, [bannerError]);

  function toggleSidebar(): void {
    setSidebarCollapsed((collapsed) => {
      const next = !collapsed;
      writeSidebarCollapsed(next);
      return next;
    });
  }

  // Ctrl/Cmd+B 与 ZCode 的 toggleSidebar 快捷键一致。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      // 设置页覆盖整个工作区时，侧栏不可见也不应被快捷键改动。
      if (settingsOpen) return;
      if (event.shiftKey || event.altKey || !isPrimaryModifier(event)) return;
      if (!matchesShortcut(event, "KeyB")) return;
      event.preventDefault();
      toggleSidebar();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [settingsOpen]);

  function startSidebarResize(event: React.PointerEvent<HTMLDivElement>): void {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    sidebarDragRef.current = {
      startX: event.clientX,
      startWidth: sidebarWidth,
    };
    setSidebarResizing(true);
  }

  function moveSidebarResize(event: React.PointerEvent<HTMLDivElement>): void {
    const drag = sidebarDragRef.current;
    if (!drag) return;
    const maxWidth = Math.max(
      MIN_SIDEBAR_WIDTH_PX,
      window.innerWidth * MAX_SIDEBAR_WIDTH_RATIO,
    );
    const next = normalizeSidebarWidth(
      Math.min(maxWidth, drag.startWidth + event.clientX - drag.startX),
    );
    setSidebarWidth(next);
  }

  function endSidebarResize(event: React.PointerEvent<HTMLDivElement>): void {
    if (!sidebarDragRef.current) return;
    sidebarDragRef.current = null;
    setSidebarResizing(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    writeSidebarWidthPx(sidebarWidth);
  }

  const activeProject =
    projects.find((project) => project.id === activeProjectId) ?? null;
  const activeSession =
    sessions.find((session) => session.id === activeSessionId) ?? null;
  // `titleSource === "default"` 表示标题尚未生成：即使旧库里残留英文
  // 默认标题，也按 ZCode 的 untitled 文案展示。
  const headerTitle = activeSession
    ? meta.titleSource === "default"
      ? t("workspace.untitled")
      : meta.title?.trim() || activeSession.title || t("workspace.untitled")
    : (activeProject?.name ?? "Vela");

  // 草稿 hero：空会话按 ZCode ConversationTimeline 的 responsiveCenteredEmptyLayout
  // 居中——顶部留白随视口伸缩（before: basis-29dvh），问候语与输入框整组居中，
  // 剩余空间沉底。草稿态与「历史上立即建行留下的空会话」共用这一块。
  const draftHero = (
    <div className="flex min-h-full flex-col items-center px-2 before:block before:min-h-[52px] before:w-full before:shrink before:basis-[29dvh] before:content-[''] after:block after:min-h-4 after:w-full after:flex-1 after:content-['']">
      <div className="flex w-full max-w-2xl shrink-0 items-center justify-center">
        {activeProject ? <DraftGreeting /> : <NoProjectSelected />}
      </div>
      <div className="mt-3 w-full max-w-2xl shrink-0">
        <Composer
          className="w-full"
          contentClassName="max-w-2xl"
          draftHeader
          onOpenSettings={openSettings}
        />
      </div>
    </div>
  );

  useEffect(() => {
    const panel = terminalPanelRef.current;
    if (!panel) return;
    if (terminalOpen) panel.expand();
    else panel.collapse();
  }, [terminalOpen, terminalPanelRef]);

  useEffect(() => {
    const panel = sidePanePanelRef.current;
    if (!panel) return;
    if (sidePaneOpen) panel.expand();
    else panel.collapse();
  }, [sidePaneOpen, sidePanePanelRef]);

  useEffect(() => {
    if (terminalOpen && activeProjectId) setTerminalRendered(true);
  }, [terminalOpen, activeProjectId]);

  // 切换项目时收起终端并卸载：旧的 shell 属于旧工作目录，留着只会让人误以为
  // 还在当前项目里执行命令。
  useEffect(() => {
    setTerminalOpen(false);
    setTerminalRendered(false);
  }, [activeProjectId]);

  // 侧栏与预览都属于当前 workspace：换项目必须清空，否则会展示上一个项目的
  // 相对路径（同名文件会被误读成新项目里的文件）。
  useEffect(() => {
    setSidePaneOpen(false);
    setPreviewRelativePath(null);
  }, [activeProjectId]);

  // 文件变更卡 → 右侧预览联动（ZCode openCodeViewerSidePane 同职责：
  // 消息区只抛"打开这个文件"的意图，由面板层展开 side pane 并选中预览）。
  const openFilePreview = useCallback(
    (relativePath: string) => {
      if (!activeProject) return;
      setSidePaneTab("files");
      setPreviewRelativePath(relativePath);
      setSidePaneOpen(true);
    },
    [activeProject],
  );

  return (
    <div className="flex h-full w-full overflow-hidden bg-[var(--color-background-win-alt)] animate-in fade-in-0 duration-200 motion-reduce:animate-none">
      {/* 侧栏宽度过渡照 ZCode：普通展开/收起 200ms ease-out；
          拖动期间关闭过渡，宽度直接跟手。折叠时保持挂载，避免回来时重新拉数据。 */}
      <div
        className={cn(
          "relative flex flex-none overflow-hidden opacity-100 transition-[width,opacity] duration-200 ease-out motion-reduce:transition-none",
          sidebarCollapsed && "pointer-events-none opacity-0",
          sidebarResizing && "transition-none",
        )}
        style={{
          // 收起后保留工作区外沿留白（Windows 6px / 其它 4px），而不是 0：
          // 内容 frame 的圆角与右/下留白是同一层外壳，左侧贴到窗口边缘会破掉这层。
          // ZCode 的 collapsedSidebarWidthPx 同样是 desktop panel inset。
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
            onOpenSettings={() => setSettingsOpen(true)}
            onToggleSidebar={toggleSidebar}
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
                      sidePaneOpen={sidePaneOpen}
                      onToggleSidePane={
                        activeProject
                          ? () => {
                              setSidePaneTab("files");
                              setSidePaneOpen((open) => !open);
                            }
                          : undefined
                      }
                    />
                  </ScopedErrorBoundary>

                  {errorMessage ? (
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
                      ) : activeSessionId === null ? (
                        // 草稿态只在没有会话时成立（ZCode `isDraft = sessionId === null`）。
                        // 已选会话但快照未到属于 loading，不能先闪一下问候语。
                        draftHero
                      ) : sessionLoading ? (
                        // 对齐 ZCode `connecting`：快照未到时内容区给加载指示，
                        // composer 保留但禁用（见 Composer 的 disabled）。
                        <>
                          <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-ui-sm text-[var(--color-foreground-subtlest)]">
                            <LoaderCircle
                              className="size-3.5 animate-spin"
                              strokeWidth={2}
                            />
                            {t("common.loading")}
                          </div>
                          <ConversationPlanCapsule />
                          <PermissionBar />
                          <Composer onOpenSettings={openSettings} />
                        </>
                      ) : totalCount === 0 ? (
                        // 旧版本「新建任务」立即建行会留下 0 行会话。ZCode 的 deferred draft
                        // 没有这种行，但库里已经存在时必须给它明确出口：按草稿 hero 渲染
                        // （问候语 + 居中 composer），而不是一条空白时间线。
                        draftHero
                      ) : (
                        // composer 与审批条进时间线的 bottom dock：会话态二者必须和消息
                        // 共用同一个滚动视口（ZCode v4 `ConversationTimeline.bottomDock`）。
                        <ConversationTimeline
                          rows={rows}
                          sessionId={activeSessionId}
                          running={control.phase === "running"}
                          waitingForPermission={pendingInteractions.length > 0}
                          hasOlder={hasOlder}
                          loadingOlder={loadingOlder}
                          onLoadOlder={() => void loadOlder()}
                          onOpenFilePreview={openFilePreview}
                          bottomDock={
                            <>
                              <ConversationPlanCapsule />
                              <PermissionBar />
                              {/* 队列面板紧贴 composer 上沿；审批条在它上方，
                                与 ZCode「阻塞交互只隐藏编辑器、队列仍可管理」一致。 */}
                              <ConversationQueuePanel />
                              {/* 轮失败原因（ZCode ChatErrorBanner 的位置：
                                紧贴输入框上方，独立于输入卡 surface）。 */}
                              {bannerError ? (
                                <div className="mx-auto mb-3 w-full max-w-6xl px-2">
                                  <SessionErrorBanner
                                    error={bannerError.error}
                                    onDismiss={dismissBannerError}
                                  />
                                </div>
                              ) : null}
                              <Composer onOpenSettings={openSettings} />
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
                  <section
                    className={cn(
                      "flex h-full min-h-0 flex-col overflow-hidden rounded-[var(--workspace-panel-radius)] border-[0.5px] border-[var(--color-border)] bg-[var(--color-background)] shadow-xs animate-in fade-in-0 slide-in-from-bottom-1 duration-150 motion-reduce:animate-none",
                      // 收起只是隐藏，不卸载：PTY 与滚动缓冲都保留。
                      !terminalOpen && "hidden",
                    )}
                  >
                    {/* 照 ZCode `Terminal.tsx`：面板内是 p-3 pb-2 的 section，标题行
                        「Terminal + shell 标签」左对齐、关闭钮 ghost 收尾；没有
                        header 分隔线，终端区与标题行之间 gap-2。 */}
                    <div className="flex h-full min-h-0 flex-col gap-2 overflow-hidden p-3 pb-2">
                      <div className="flex shrink-0 items-center gap-2">
                        <div className="flex min-w-0 shrink-0 items-center gap-2">
                          <div className="truncate text-ui-base font-medium text-[var(--color-foreground)]">
                            Terminal
                          </div>
                          <div className="shrink-0 text-ui-base text-[var(--color-foreground-subtle)]">
                            {activeProject.name}
                          </div>
                        </div>
                        <div className="min-w-0 flex-1" />
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={t("workspace.closeTerminal")}
                          title={t("workspace.closeTerminal")}
                          onClick={() => setTerminalOpen(false)}
                        >
                          <X className="size-4" strokeWidth={2} />
                        </Button>
                      </div>
                      <div className="min-h-0 flex-1 overflow-hidden">
                        <TerminalPane rootPath={activeProject.rootPath} />
                      </div>
                    </div>
                  </section>
                ) : null}
              </ResizablePanel>
            </ResizablePanelGroup>
          </ResizablePanel>

          <WorkspaceResizeHandle
            className={
              sidePaneOpen && activeProject
                ? "aria-[orientation=vertical]:w-[3px]"
                : "hidden"
            }
          />

          <ResizablePanel
            id="files"
            panelRef={sidePanePanelRef}
            collapsible
            collapsedSize="0px"
            defaultSize="45%"
            minSize="360px"
            className="min-h-0 min-w-0"
            onResize={() => {
              const panel = sidePanePanelRef.current;
              if (!panel) return;
              if (!sidePaneOpen && !panel.isCollapsed()) panel.collapse();
              if (sidePaneOpen && panel.isCollapsed()) panel.expand();
            }}
          >
            {activeProject ? (
              <section
                className={cn(
                  "h-full min-h-0 overflow-hidden rounded-[var(--workspace-panel-radius)] border-[0.5px] border-[var(--color-border)] bg-[var(--color-background)] shadow-xs animate-in fade-in-0 duration-150 motion-reduce:animate-none",
                  // 面板折叠由 React 状态唯一决定：持久化布局偶尔会把 panel
                  // 恢复成极窄宽度，内容若继续渲染就会被裁成一条竖排文字。
                  // hidden 只隐藏、不卸载，文件树展开态与预览滚动位置都保留。
                  !sidePaneOpen && "hidden",
                )}
              >
                <WorkspaceSidePane
                  activeTab={sidePaneTab}
                  onSelectTab={setSidePaneTab}
                  rootPath={activeProject.rootPath}
                  workspaceName={activeProject.name}
                  previewRelativePath={previewRelativePath}
                  onOpenPreview={setPreviewRelativePath}
                  onClosePreview={() => setPreviewRelativePath(null)}
                  onTogglePane={() => setSidePaneOpen(false)}
                />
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
          <SettingsPage onBack={() => setSettingsOpen(false)} />
        </div>
      ) : null}
    </div>
  );
}
