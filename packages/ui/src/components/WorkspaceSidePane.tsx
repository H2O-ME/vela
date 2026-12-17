import { PanelRightClose } from "lucide-react";
import { WindowControls } from "./WindowControls.js";
import { Button } from "./ui/button.js";
import { FileManagerPane } from "../workspace-file-tree/FileManagerPane.js";
import { WorkspaceTerminalPanel } from "./WorkspaceTerminalPanel.js";
import { SidePaneTabStrip } from "./side-pane/SidePaneTabStrip.js";
import { SidePaneTabLauncher } from "./side-pane/SidePaneTabLauncher.js";
import { SubagentSessionPane } from "./SubagentSessionPane.js";
import { GitPane } from "./side-pane/GitPane.js";
import { SubagentDirectoryPane } from "./side-pane/SubagentDirectoryPane.js";
import { BackgroundBashOutputSidePane } from "./side-pane/BackgroundBashOutputSidePane.js";
import { t } from "../i18n/messages.js";
import type {
  GitReviewTarget,
  OpenSubagentSideTabRequest,
  SidePaneTab,
  SidePaneTabState,
} from "../lib/sidePaneTabs.js";

/**
 * 工作区右侧 side pane —— **多标签页**。
 *
 * 结构照 ZCode `AnimatedSidePanePanel`：
 *
 *   h-12 tab 条（横向滚动 + `+` + 面板开关 + 窗控）
 *   └ 内容区：按 activeTab.kind 分流
 *       ├ files    → FileManagerPane（目录树 + 预览）
 *       ├ terminal → WorkspaceTerminalPanel（项目终端）
 *       └ new-tab  → SidePaneTabLauncher（启动器）
 *
 * 状态与动作由 `useSidePaneTabs` 唯一持有（在 Workbench 里调用一次），
 * 本组件只做渲染 —— ZCode 的 `AnimatedSidePanePanel` 同样收 callback，
 * 不自己管 tabs。
 *
 * 每个 files tab 自己记 `previewRelativePath`（ZCode
 * `FileManagerSidePaneTab.source` 同职责）：一个 tab 看 A 文件、另一个看
 * B 文件互不干扰，这是多标签页真正的用处。
 */
export function WorkspaceSidePane({
  state,
  visible,
  rootPath,
  workspaceName,
  onActivate,
  onClose,
  onCloseOthers,
  onCloseAll,
  onAdd,
  onOpenFiles,
  onOpenTerminal,
  onOpenFile,
  onOpenGitReview,
  onOpenChildSession,
  onOpenPreview,
  onClosePreview,
  onTogglePane,
}: {
  state: SidePaneTabState;
  visible: boolean;
  rootPath: string;
  workspaceName?: string;
  onActivate(tabId: string): void;
  onClose(tabId: string): void;
  onCloseOthers(tabId: string): void;
  onCloseAll(): void;
  onAdd(): void;
  onOpenFiles(): void;
  onOpenTerminal(): void;
  onOpenFile(relativePath: string): void;
  onOpenGitReview(target: GitReviewTarget): void;
  onOpenChildSession(request: OpenSubagentSideTabRequest): void;
  onOpenPreview(relativePath: string): void;
  onClosePreview(): void;
  onTogglePane(): void;
}) {
  const activeTab =
    state.tabs.find((tab) => tab.id === state.activeTabId) ?? state.tabs[0];

  return (
    <aside aria-label={t("vela.sidePanel")} className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-[var(--color-background)]">
      <SidePaneTabStrip
        tabs={state.tabs}
        activeTabId={activeTab?.id ?? ""}
        onActivate={onActivate}
        onClose={onClose}
        onCloseOthers={onCloseOthers}
        onCloseAll={onCloseAll}
        onAdd={onAdd}
        trailing={
          <>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t("workspace.closeSidePane")}
              title={t("workspace.closeSidePane")}
              onClick={onTogglePane}
            >
              <PanelRightClose className="size-4" strokeWidth={1.8} />
            </Button>
            <WindowControls />
          </>
        }
      />
      <div
        role="tabpanel"
        id={activeTab && `panel-${activeTab.id}`}
        aria-labelledby={activeTab?.id}
        className="min-h-0 min-w-0 flex-1 overflow-hidden"
      >
        {activeTab ? (
          <SidePaneTabContent
            tab={activeTab}
            visible={visible}
            onCloseTerminal={() => onClose(activeTab.id)}
            rootPath={rootPath}
            workspaceName={workspaceName}
            onOpenFiles={onOpenFiles}
            onOpenTerminal={onOpenTerminal}
            onOpenFile={onOpenFile}
            onOpenGitReview={onOpenGitReview}
            onOpenChildSession={onOpenChildSession}
            onOpenPreview={onOpenPreview}
            onClosePreview={onClosePreview}
          />
        ) : null}
      </div>
    </aside>
  );
}

function SidePaneTabContent({
  tab,
  visible,
  onCloseTerminal,
  rootPath,
  workspaceName,
  onOpenFiles,
  onOpenTerminal,
  onOpenFile,
  onOpenGitReview,
  onOpenChildSession,
  onOpenPreview,
  onClosePreview,
}: {
  tab: SidePaneTab;
  visible: boolean;
  onCloseTerminal(): void;
  rootPath: string;
  workspaceName?: string;
  onOpenFiles(): void;
  onOpenTerminal(): void;
  onOpenFile(relativePath: string): void;
  onOpenGitReview(target: GitReviewTarget): void;
  onOpenChildSession(request: OpenSubagentSideTabRequest): void;
  onOpenPreview(relativePath: string): void;
  onClosePreview(): void;
}) {
  if (tab.kind === "new-tab") {
    return (
      <SidePaneTabLauncher
        onOpenFiles={onOpenFiles}
        onOpenTerminal={onOpenTerminal}
      />
    );
  }
  if (tab.kind === "terminal") {
    return (
      <WorkspaceTerminalPanel
        projectRootPath={rootPath}
        open
        embedded
        onClose={onCloseTerminal}
      />
    );
  }
  if (tab.kind === "session") {
    return <SubagentSessionPane key={tab.sessionId} sessionId={tab.sessionId} />;
  }
  if (tab.kind === "git") {
    return <GitPane rootPath={rootPath} target={tab.target} onOpenFile={onOpenFile} onSelect={onOpenGitReview} />;
  }
  if (tab.kind === "subagent-directory") {
    return <SubagentDirectoryPane key={tab.id} sessionId={tab.sessionId} onOpen={onOpenChildSession} />;
  }
  if (tab.kind === "background-bash") {
    return <BackgroundBashOutputSidePane key={tab.id} visible={visible} sessionId={tab.sessionId} workId={tab.workId} />;
  }
  return (
    <FileManagerPane
      rootPath={rootPath}
      workspaceName={workspaceName}
      previewRelativePath={tab.previewRelativePath}
      previewPatch={tab.previewPatch ?? null}
      onOpenPreview={onOpenPreview}
      onClosePreview={onClosePreview}
    />
  );
}
