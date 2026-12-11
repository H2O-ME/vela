import { useLayoutEffect, useState } from "react";
import { FolderOpen, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { usePanelRef } from "react-resizable-panels";
import { cn } from "../lib/cn.js";
import { Button } from "../components/ui/button.js";
import { PreviewPane } from "../components/PreviewPane.js";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  WORKSPACE_RESIZE_HANDLE_CLASS_NAME,
} from "../components/ui/resizable.js";
import { WorkspaceFileTree } from "../workspace-file-tree/WorkspaceFileTree.js";
import { t } from "../i18n/messages.js";

/**
 * 文件管理器：目录树 + 只读预览的横向分栏。
 *
 * 布局对齐 ZCode `WorkspaceFileTree.tsx` 顶层的 `FileManagerPane`：
 * - 头部 40px、`border-b border-border bg-surface/30`，左侧目录开关带竖分隔线；
 * - 内部分隔线复用工作区 handle（透明热区 + 交互时 2px 线），再叠一条上下贴边的
 *   1px 边框线——内部分隔没有面板圆角，高亮需上下贴边并与目录边框共用中线；
 * - 右侧预览无选中文件时显示空态。
 */

const FILE_MANAGER_PANEL_IDS = ["directory", "preview"];
const NAVIGATION_DEFAULT_SIZE = "192px";

export function FileManagerPane({
  rootPath,
  workspaceName,
  previewRelativePath,
  previewPatch,
  onOpenPreview,
  onClosePreview,
}: {
  rootPath: string;
  workspaceName?: string;
  previewRelativePath: string | null;
  /** diff 快照（轮尾变更卡「审查」打开时有值；普通文件打开为 null）。 */
  previewPatch?: { beforeContent: string | null; afterContent: string | null } | null;
  onOpenPreview(relativePath: string): void;
  onClosePreview(): void;
}) {
  const [navigationOpen, setNavigationOpen] = useState(true);
  const directoryPanelRef = usePanelRef();
  const [headerContainer, setHeaderContainer] = useState<HTMLDivElement | null>(
    null,
  );

  useLayoutEffect(() => {
    const panel = directoryPanelRef.current;
    if (!panel) return;
    if (navigationOpen) panel.expand();
    else panel.collapse();
  }, [navigationOpen, directoryPanelRef]);

  // 预览关闭后恢复目录面板：否则用户会看到一个只剩空态的预览区，
  // 还以为文件树被隐藏了。
  useLayoutEffect(() => {
    if (!previewRelativePath) setNavigationOpen(true);
  }, [previewRelativePath]);

  const navigationLabel = navigationOpen
    ? t("fileManager.hideNavigation")
    : t("fileManager.showNavigation");

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="flex h-10 shrink-0 items-center border-b border-[var(--color-border)] bg-[var(--color-surface)]/30">
        <div className="flex shrink-0 items-center border-r border-[var(--color-border)] px-1.5">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={navigationLabel}
            title={navigationLabel}
            aria-expanded={navigationOpen}
            onClick={() => setNavigationOpen((open) => !open)}
          >
            {navigationOpen ? (
              <PanelLeftClose className="size-4" strokeWidth={1.8} />
            ) : (
              <PanelLeftOpen className="size-4" strokeWidth={1.8} />
            )}
          </Button>
        </div>
        {/* 唯一头部容器（ZCode `headerContainer` 同机制）：PreviewPane 把
            面包屑与动作 portal 到这里，本组件不再自画第二条 header。 */}
        <div ref={setHeaderContainer} className="flex min-w-0 flex-1 items-center">
          {!previewRelativePath ? (
            <span className="truncate px-3 text-ui-base text-[var(--color-foreground-subtle)]">
              {t("fileManager.title")}
            </span>
          ) : null}
        </div>
      </div>

      <ResizablePanelGroup
        orientation="horizontal"
        layoutId="file-manager-layout"
        panelIds={FILE_MANAGER_PANEL_IDS}
        className="min-h-0 flex-1"
      >
        <ResizablePanel
          id="directory"
          panelRef={directoryPanelRef}
          collapsible
          collapsedSize="0px"
          defaultSize={NAVIGATION_DEFAULT_SIZE}
          minSize="160px"
          maxSize="60%"
          className="h-full min-w-0"
        >
          {rootPath ? (
            <WorkspaceFileTree
              key={rootPath}
              rootPath={rootPath}
              workspaceName={workspaceName}
              activePreviewRelativePath={previewRelativePath}
              onOpenPreview={onOpenPreview}
            />
          ) : null}
        </ResizablePanel>

        <ResizableHandle
          className={
            cn(
              WORKSPACE_RESIZE_HANDLE_CLASS_NAME,
              // 内部分隔线没有面板圆角，高亮需上下贴边，并与目录边框共用热区中线。
              "before:pointer-events-none before:absolute before:inset-y-0 before:left-1/2 before:w-px before:-translate-x-1/2 before:bg-[var(--color-border)] before:content-[''] after:inset-y-0 after:rounded-none after:left-1/2 after:-translate-x-1/2",
              !navigationOpen && "hidden",
            )
          }
        />

        <ResizablePanel
          id="preview"
          collapsible
          collapsedSize="0px"
          minSize="160px"
          className="min-h-0 min-w-0"
        >
          {previewRelativePath ? (
            <PreviewPane
              rootPath={rootPath}
              relativePath={previewRelativePath}
              workspaceName={workspaceName}
              headerContainer={headerContainer}
              onClose={onClosePreview}
              previewPatch={previewPatch ?? null}
            />
          ) : (
            <PreviewEmpty />
          )}
        </ResizablePanel>
      </ResizablePanelGroup>
    </div>
  );
}

function PreviewEmpty() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-4 text-ui-base text-[var(--color-foreground-subtle)]">
      <FolderOpen className="size-6" strokeWidth={1.6} />
      <span>{t("fileManager.empty")}</span>
    </div>
  );
}
