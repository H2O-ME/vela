import { useEffect, useState } from "react";
import { cn } from "../lib/cn.js";
import {
  AlertCircle,
  Folder,
  LoaderCircle,
  PanelRightClose,
  PanelRightOpen,
  SquareTerminal,
  X,
} from "lucide-react";
import { usePanelRef } from "react-resizable-panels";
import { useVelaStore } from "../store/StoreProvider.js";
import { ProjectSidebar } from "./ProjectSidebar.js";
import { ConversationTimeline } from "./ConversationTimeline.js";
import { Composer } from "./Composer.js";
import { PermissionBar } from "./PermissionBar.js";
import { SettingsPage } from "./settings/SettingsPage.js";
import { TerminalPane } from "./TerminalPane.js";
import { WindowControls } from "./WindowControls.js";
import { DraftGreeting } from "./DraftGreeting.js";
import { WorkspaceSidePane, type WorkspaceSidePaneTab } from "./WorkspaceSidePane.js";
import { Button } from "./ui/button.js";
import { ResizablePanel, ResizablePanelGroup, WorkspaceResizeHandle } from "./ui/resizable.js";
import { t } from "../i18n/messages.js";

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
  const meta = useVelaStore((state) => state.meta);
  const createSession = useVelaStore((state) => state.createSession);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [sidePaneOpen, setSidePaneOpen] = useState(false);
  const [sidePaneTab, setSidePaneTab] = useState<WorkspaceSidePaneTab>("files");
  const [previewRelativePath, setPreviewRelativePath] = useState<string | null>(null);
  const terminalPanelRef = usePanelRef();
  const sidePanePanelRef = usePanelRef();

  const activeProject = projects.find((project) => project.id === activeProjectId) ?? null;
  const activeSession = sessions.find((session) => session.id === activeSessionId) ?? null;
  // `titleSource === "default"` 表示标题尚未生成：即使旧库里残留英文
  // 默认标题，也按 ZCode 的 untitled 文案展示。
  const headerTitle = activeSession
    ? meta.titleSource === "default"
      ? t("workspace.untitled")
      : meta.title?.trim() || activeSession.title || t("workspace.untitled")
    : (activeProject?.name ?? "Vela");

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

  // 切换项目时收起终端：旧的 shell 属于旧工作目录，留着只会让人误以为
  // 还在当前项目里执行命令。
  useEffect(() => {
    setTerminalOpen(false);
  }, [activeProjectId]);

  // 侧栏与预览都属于当前 workspace：换项目必须清空，否则会展示上一个项目的
  // 相对路径（同名文件会被误读成新项目里的文件）。
  useEffect(() => {
    setSidePaneOpen(false);
    setPreviewRelativePath(null);
  }, [activeProjectId]);

  return (
    <div className="flex h-full w-full overflow-hidden bg-[var(--color-background-win-alt)]">
      <ProjectSidebar onOpenSettings={() => setSettingsOpen(true)} />

      <div className="flex min-w-0 flex-1 flex-col pr-[var(--workspace-outer-gap)] pb-[var(--workspace-outer-gap)]">
        {/* Windows/Linux 顶部拖拽留白：与 ZCode 的 6px 外沿一致。 */}
        <div className="h-[var(--workspace-outer-gap)] flex-none app-drag" />

        <ResizablePanelGroup
          orientation="horizontal"
          layoutId="workspace-frames"
          panelIds={["conversation-column", "files"]}
          className="min-h-0 flex-1"
        >
          <ResizablePanel id="conversation-column" minSize="360px" className="min-w-0">
            <ResizablePanelGroup
              orientation="vertical"
              layoutId="workspace-conversation-column-layout"
              panelIds={["conversation", "terminal"]}
              className="h-full min-h-0"
            >
              <ResizablePanel id="conversation" minSize="35%" className="min-h-0">
                <section className="relative flex h-full min-h-0 flex-col overflow-hidden rounded-[var(--workspace-panel-radius)] border-[0.5px] border-[var(--color-border)] bg-[var(--color-background)] shadow-xs">
                  <WorkspaceHeader
                    title={headerTitle}
                    workspacePath={activeProject?.rootPath ?? null}
                    hasStartedTask={rows.length > 0}
                    connected={connected}
                    terminalOpen={terminalOpen}
                    onToggleTerminal={
                      activeProject ? () => setTerminalOpen((open) => !open) : undefined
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

                  {errorMessage ? (
                    <ErrorBanner message={errorMessage} onDismiss={clearError} />
                  ) : null}

                  <div className="flex min-h-0 flex-1 flex-col">
                    {rows.length === 0 ? (
                      // 草稿 hero：空会话按 ZCode ConversationTimeline 的
                      // responsiveCenteredEmptyLayout 居中——顶部留白随视口伸缩
                      // （before: basis-29dvh），问候语与输入框整组居中，剩余空间沉底。
                      <div className="flex min-h-full flex-col items-center px-2 before:block before:min-h-[52px] before:w-full before:shrink before:basis-[29dvh] before:content-[''] after:block after:min-h-4 after:w-full after:flex-1 after:content-['']">
                        <div className="flex w-full max-w-2xl shrink-0 items-center justify-center">
                          {activeSessionId ? (
                            <DraftGreeting />
                          ) : (
                            <EmptySession
                              onCreateSession={() => void createSession()}
                              hasSession={false}
                              projectSelected={activeProject !== null}
                            />
                          )}
                        </div>
                        <div className="mt-3 w-full max-w-2xl shrink-0">
                          <Composer className="w-full" contentClassName="max-w-2xl" draftHeader />
                        </div>
                      </div>
                    ) : (
                      <>
                        <ConversationTimeline rows={rows} />
                        <PermissionBar />
                        <Composer />
                      </>
                    )}
                  </div>
                </section>
              </ResizablePanel>

              <WorkspaceResizeHandle className={terminalOpen ? undefined : "hidden"} />

              <ResizablePanel
                id="terminal"
                panelRef={terminalPanelRef}
                collapsible
                collapsedSize="0px"
                defaultSize="28%"
                minSize="120px"
                className="min-h-0"
              >
                {terminalOpen && activeProject ? (
                  <section className="flex h-full min-h-0 flex-col overflow-hidden rounded-[var(--workspace-panel-radius)] border-[0.5px] border-[var(--color-border)] bg-[var(--color-background)] shadow-xs">
                    <div className="flex h-10 flex-none items-center gap-2 border-b border-[var(--color-border)] px-3 text-ui-xs text-[var(--color-foreground-subtlest)]">
                      <SquareTerminal className="size-3.5" strokeWidth={1.8} />
                      <span className="font-medium text-[var(--color-foreground-subtle)]">
                        Terminal
                      </span>
                      <span className="min-w-0 flex-1 truncate font-mono">
                        {activeProject.rootPath}
                      </span>
                      <button
                        type="button"
                        className="rounded-md p-1 transition-colors hover:bg-[var(--color-hover)] hover:text-[var(--color-foreground)]"
                        title={t("workspace.closeTerminal")}
                        onClick={() => setTerminalOpen(false)}
                      >
                        <X className="size-3.5" strokeWidth={2} />
                      </button>
                    </div>
                    <div className="min-h-0 flex-1 pb-1">
                      <TerminalPane rootPath={activeProject.rootPath} />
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
          >
            {activeProject ? (
              <section className="h-full min-h-0 overflow-hidden rounded-[var(--workspace-panel-radius)] border-[0.5px] border-[var(--color-border)] bg-[var(--color-background)] shadow-xs">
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

      {settingsOpen ? <SettingsPage onBack={() => setSettingsOpen(false)} /> : null}
    </div>
  );
}

function WorkspaceHeader({
  title,
  workspacePath,
  hasStartedTask,
  connected,
  terminalOpen,
  onToggleTerminal,
  sidePaneOpen,
  onToggleSidePane,
}: {
  title: string;
  workspacePath: string | null;
  /** 草稿态（还没有任何内容行）对齐 ZCode `variant="draft"`：左侧留空、分隔线透明。 */
  hasStartedTask: boolean;
  connected: boolean;
  terminalOpen: boolean;
  onToggleTerminal?: () => void;
  sidePaneOpen: boolean;
  onToggleSidePane?: () => void;
}) {
  return (
    <header
      className={cn(
        "relative flex h-12 w-full flex-none items-center justify-between gap-2 border-b p-2 app-drag",
        hasStartedTask
          ? "border-[var(--color-border)]/50"
          : "border-transparent",
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden app-no-drag">
        {hasStartedTask ? (
          <>
            {workspacePath ? (
              <span
                className="flex size-7 shrink-0 items-center justify-center rounded-md text-[var(--color-foreground-subtle)]"
                title={workspacePath}
              >
                <Folder className="size-4" strokeWidth={1.8} />
              </span>
            ) : null}
            <span className="min-w-0 truncate text-ui-base font-medium text-[var(--color-foreground)]">
              {title}
            </span>
          </>
        ) : (
          // ZCode 草稿 header 左侧是 aria-hidden 占位：上下文入口只属于已开始的会话。
          <div className="min-w-0 flex-1" aria-hidden="true" />
        )}
      </div>

      <div className="flex shrink-0 items-center gap-0.5 app-no-drag">
        {!connected ? (
          <span className="flex shrink-0 items-center gap-1 pr-1.5 text-ui-xs text-[var(--color-danger)]">
            <LoaderCircle className="size-3 animate-spin" strokeWidth={2} />
            {t("workspace.connecting")}
          </span>
        ) : null}
        {onToggleTerminal ? (
          <Button
            variant="ghost"
            size="icon"
            title={t("terminal.title")}
            aria-pressed={terminalOpen}
            className={terminalOpen ? "bg-[var(--color-selected)] !text-[var(--color-foreground)]" : undefined}
            onClick={onToggleTerminal}
          >
            <SquareTerminal className="size-4" strokeWidth={1.8} />
          </Button>
        ) : null}
        {!sidePaneOpen && onToggleSidePane ? (
          <Button
            variant="ghost"
            size="icon"
            title={t("workspace.openSidePane")}
            onClick={onToggleSidePane}
          >
            <PanelRightOpen className="size-4" strokeWidth={1.8} />
          </Button>
        ) : null}
        {!sidePaneOpen ? <WindowControls /> : null}
      </div>
    </header>
  );
}

function ErrorBanner({ message, onDismiss }: { message: string; onDismiss(): void }) {
  return (
    <div className="flex flex-none items-start gap-2 border-b border-[var(--color-danger)]/25 bg-[var(--color-danger-surface)] px-3 py-2">
      <AlertCircle
        className="mt-0.5 size-3.5 flex-none text-[var(--color-danger)]"
        strokeWidth={2}
      />
      <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-ui-sm leading-relaxed text-[var(--color-danger)] select-text">
        {message}
      </span>
      <button
        type="button"
        onClick={onDismiss}
        className="flex-none rounded-md p-0.5 text-[var(--color-danger)] opacity-60 transition-opacity hover:opacity-100"
        aria-label={t("common.close")}
      >
        <X className="size-3.5" strokeWidth={2} />
      </button>
    </div>
  );
}

function EmptySession({
  onCreateSession,
  hasSession,
  projectSelected,
}: {
  onCreateSession(): void;
  hasSession: boolean;
  projectSelected?: boolean;
}) {
  if (hasSession) {
    return (
      <div className="flex max-w-md flex-col items-center gap-2 px-6 text-center">
        <p className="text-ui-base text-[var(--color-foreground-subtle)]">
          {t("vela.describeTask")}
        </p>
        <p className="text-ui-sm leading-relaxed text-[var(--color-foreground-subtlest)]">
          Vela 可以读取和编辑文件、搜索工作区并运行命令；任何有风险的操作都会先征求你的同意。
        </p>
      </div>
    );
  }

  if (projectSelected === false) {
    return (
      <div className="flex max-w-sm flex-col items-center gap-2 px-6 text-center">
        <p className="text-ui-base text-[var(--color-foreground-subtle)]">
          {t("vela.noProjectSelected")}
        </p>
        <p className="text-ui-sm leading-relaxed text-[var(--color-foreground-subtlest)]">
          {t("vela.addProjectHint")}
        </p>
      </div>
    );
  }

  return (
    <div className="flex max-w-sm flex-col items-center gap-3 px-6 text-center">
      <p className="text-ui-lg font-medium text-[var(--color-foreground)]">
        {t("vela.readyTitle")}
      </p>
      <p className="text-ui-sm leading-relaxed text-[var(--color-foreground-subtlest)]">
        {t("vela.readyHint")}
      </p>
      <Button variant="secondary" size="sm" onClick={onCreateSession}>
        {t("taskList.newThread")}
      </Button>
    </div>
  );
}
