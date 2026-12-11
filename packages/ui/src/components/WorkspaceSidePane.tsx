import { PanelRightClose } from "lucide-react";
import { WindowControls } from "./WindowControls.js";
import { Button } from "./ui/button.js";
import { FileManagerPane } from "../workspace-file-tree/FileManagerPane.js";
import { WorkspaceTerminalPanel } from "./WorkspaceTerminalPanel.js";
import { SidePaneTabStrip } from "./side-pane/SidePaneTabStrip.js";
import { SidePaneTabLauncher } from "./side-pane/SidePaneTabLauncher.js";
import { SubagentSessionPane } from "./SubagentSessionPane.js";
import { t } from "../i18n/messages.js";
import type {
  FilesSidePaneTab,
  SessionSidePaneTab,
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
  rootPath,
  workspaceName,
  onActivate,
  onClose,
  onCloseOthers,
  onCloseAll,
  onAdd,
  onOpenFiles,
  onOpenTerminal,
  onOpenPreview,
  onClosePreview,
  onTogglePane,
}: {
  state: SidePaneTabState;
  rootPath: string;
  workspaceName?: string;
  onActivate(tabId: string): void;
  onClose(tabId: string): void;
  onCloseOthers(tabId: string): void;
  onCloseAll(): void;
  onAdd(): void;
  onOpenFiles(): void;
  onOpenTerminal(): void;
  onOpenPreview(relativePath: string): void;
  onClosePreview(): void;
  onTogglePane(): void;
}) {
  const activeTab =
    state.tabs.find((tab) => tab.id === state.activeTabId) ?? state.tabs[0];

  return (
    <aside className="flex h-full min-h-0 flex-col bg-[var(--color-background)]">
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
      <div className="min-h-0 flex-1">
        {activeTab ? (
          <SidePaneTabContent
            tab={activeTab}
            rootPath={rootPath}
            workspaceName={workspaceName}
            onOpenFiles={onOpenFiles}
            onOpenTerminal={onOpenTerminal}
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
  rootPath,
  workspaceName,
  onOpenFiles,
  onOpenTerminal,
  onOpenPreview,
  onClosePreview,
}: {
  tab: SidePaneTab;
  rootPath: string;
  workspaceName?: string;
  onOpenFiles(): void;
  onOpenTerminal(): void;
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
        onClose={onClosePreview}
      />
    );
  }
  if (tab.kind === "session") {
    // 子会话 tab：只读时间线（ZCode 从 Agent 行打开右侧 panel 的同一边界）。
    const session = tab as SessionSidePaneTab;
    return (
      <SubagentSessionPane sessionId={session.sessionId} />
    );
  }
  return (
    <FileManagerPane
      rootPath={rootPath}
      workspaceName={workspaceName}
      previewRelativePath={(tab as FilesSidePaneTab).previewRelativePath}
      previewPatch={(tab as FilesSidePaneTab).previewPatch ?? null}
      onOpenPreview={onOpenPreview}
      onClosePreview={onClosePreview}
    />
  );
}
