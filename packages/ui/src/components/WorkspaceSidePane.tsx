import { Files, PanelRightClose } from "lucide-react";
import { cn } from "../lib/cn.js";
import { Button } from "./ui/button.js";
import { WindowControls } from "./WindowControls.js";
import { FileManagerPane } from "../workspace-file-tree/FileManagerPane.js";
import { t } from "../i18n/messages.js";

/**
 * 工作区右侧 side pane。
 *
 * 对齐 ZCode `AnimatedSidePanePanel` 的头部结构：
 * - Side Header 是一个 48px 的 tab 栏，与 WorkspaceHeader 顶部对齐；
 * - tab 是 ghost 风格，选中用 `bg-selected`，没有 outline 边框；
 * - Side Pane 开关在打开时移到 Side Header 右侧，窗控也从 WorkspaceHeader 移到这里。
 */

export type WorkspaceSidePaneTab = "files";

export function WorkspaceSidePane({
  activeTab,
  onSelectTab,
  rootPath,
  workspaceName,
  previewRelativePath,
  onOpenPreview,
  onClosePreview,
  onTogglePane,
}: {
  activeTab: WorkspaceSidePaneTab;
  onSelectTab(tab: WorkspaceSidePaneTab): void;
  rootPath: string;
  workspaceName?: string;
  previewRelativePath: string | null;
  onOpenPreview(relativePath: string): void;
  onClosePreview(): void;
  onTogglePane(): void;
}) {
  return (
    <aside className="flex h-full min-h-0 flex-col bg-[var(--color-background)]">
      <div
        role="tablist"
        aria-label={t("vela.sidePanel")}
        className="flex h-12 shrink-0 items-center gap-1 border-b border-[var(--color-border)]/50 p-2 app-drag"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "files"}
          onClick={() => onSelectTab("files")}
          className={cn(
            "flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-ui-base transition-colors app-no-drag",
            activeTab === "files"
              ? "bg-[var(--color-selected)] text-[var(--color-foreground)]"
              : "text-[var(--color-foreground-subtle)] hover:bg-[var(--color-hover)] hover:text-[var(--color-foreground)]",
          )}
        >
          <Files className="size-4" strokeWidth={1.8} />
          {t("fileManager.title")}
        </button>

        <div className="min-w-0 flex-1" />

        <div className="flex shrink-0 items-center gap-0.5 app-no-drag">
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
        </div>
      </div>

      <div className="min-h-0 flex-1">
        {activeTab === "files" ? (
          <FileManagerPane
            rootPath={rootPath}
            workspaceName={workspaceName}
            previewRelativePath={previewRelativePath}
            onOpenPreview={onOpenPreview}
            onClosePreview={onClosePreview}
          />
        ) : null}
      </div>
    </aside>
  );
}
