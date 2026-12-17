import { useLayoutEffect, useRef, useState } from "react";
import { FolderOpen, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { usePanelRef } from "react-resizable-panels";
import { cn } from "../lib/cn.js";
import { buttonVariants } from "../components/ui/button.js";
import { PreviewPane } from "../components/PreviewPane.js";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  WORKSPACE_RESIZE_HANDLE_CLASS_NAME,
} from "../components/ui/resizable.js";
import { WorkspaceFileTree } from "./WorkspaceFileTree.js";
import { t } from "../i18n/messages.js";

const FILE_MANAGER_PANEL_IDS = ["directory", "preview"];
// 默认目录 192px，加上分隔条，留约 280px 给预览。
const SPLIT_MIN_WIDTH = 480;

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
  const containerRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const directoryRef = useRef<HTMLDivElement>(null);
  const directoryPanelRef = usePanelRef();
  const [compact, setCompact] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [directoryCollapsed, setDirectoryCollapsed] = useState(false);
  const [headerContainer, setHeaderContainer] = useState<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const measure = () => {
      // 整个侧栏隐藏时宽度为零，保留收起前的视图。
      const width = container.clientWidth;
      if (width > 0) setCompact(width < SPLIT_MIN_WIDTH);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    // 从聊天或变更卡打开文件也应直接看到预览。
    setBrowsing(false);
    if (!compact && !previewRelativePath) directoryPanelRef.current?.expand();
  }, [compact, previewRelativePath, previewPatch, directoryPanelRef]);

  const navigationOpen = compact ? !previewRelativePath || browsing : !directoryCollapsed;
  const navigationLabel = navigationOpen
    ? t("fileManager.hideNavigation")
    : t("fileManager.showNavigation");

  function toggleNavigation() {
    if (compact) setBrowsing(!navigationOpen);
    else if (navigationOpen) directoryPanelRef.current?.collapse();
    else directoryPanelRef.current?.expand();
  }

  const pendingFocus = useRef<"toggle" | "tree" | null>(null);
  function openPreview(path: string) {
    if (compact) {
      // 重选同一文件也要退出目录，等切换按钮可用后再移交焦点。
      setBrowsing(false);
      pendingFocus.current = "toggle";
    }
    onOpenPreview(path);
  }

  useLayoutEffect(() => {
    if (pendingFocus.current === "toggle" && previewRelativePath) {
      pendingFocus.current = null;
      toggleRef.current?.focus({ preventScroll: true });
    }
    if (previewRelativePath || !navigationOpen || pendingFocus.current !== "tree") return;
    pendingFocus.current = null;
    const directory = directoryRef.current;
    const target = directory?.querySelector<HTMLElement>('[aria-current="true"], [role="tree"]')
      ?? directory?.querySelector("input");
    target?.focus({ preventScroll: true });
  }, [navigationOpen, previewRelativePath]);

  return (
    <div ref={containerRef} className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
      <div
        className={cn(
          "flex h-10 min-w-0 shrink-0 items-center border-b border-border bg-background",
          compact && !previewRelativePath && "hidden",
        )}
      >
        <div className="flex shrink-0 items-center border-r border-[var(--color-border)] px-1">
          <button
            ref={toggleRef}
            type="button"
            className={buttonVariants({ variant: "ghost", size: "icon-md" })}
            aria-label={navigationLabel}
            title={navigationLabel}
            aria-expanded={navigationOpen}
            aria-controls="directory"
            disabled={compact && !previewRelativePath}
            onClick={toggleNavigation}
          >
            {navigationOpen ? (
              <PanelLeftClose className="size-4" strokeWidth={1.8} />
            ) : (
              <PanelLeftOpen className="size-4" strokeWidth={1.8} />
            )}
          </button>
        </div>
        <div ref={setHeaderContainer} className="flex min-w-0 flex-1 items-center">
          {!previewRelativePath ? (
            <span className="truncate px-3 text-ui-base font-medium">{t("fileManager.title")}</span>
          ) : null}
        </div>
      </div>

      {/* 窄栏只切换内容层的可见性和定位。两侧都保持挂载，切换不将 0/100
          写回分栏布局，也不重置树的展开状态、搜索或预览滚动位置。 */}
      <ResizablePanelGroup
        orientation="horizontal"
        layoutId="file-manager-layout"
        panelIds={FILE_MANAGER_PANEL_IDS}
        disabled={compact}
        className="relative min-h-0 min-w-0 flex-1"
      >
        <ResizablePanel
          id="directory"
          elementRef={directoryRef}
          panelRef={directoryPanelRef}
          collapsible
          collapsedSize="0px"
          defaultSize="192px"
          minSize="160px"
          maxSize="60%"
          onResize={({ asPercentage }) => setDirectoryCollapsed(asPercentage === 0)}
          inert={!navigationOpen}
          style={{ overflow: "hidden" }}
          className={cn("h-full min-h-0 min-w-0", compact && "absolute inset-0", !navigationOpen && "invisible")}
        >
          {rootPath ? (
            <WorkspaceFileTree
              key={rootPath}
              rootPath={rootPath}
              workspaceName={workspaceName}
              activePreviewRelativePath={previewRelativePath}
              onOpenPreview={openPreview}
            />
          ) : null}
        </ResizablePanel>

        <ResizableHandle
          disabled={compact}
          className={cn(
            WORKSPACE_RESIZE_HANDLE_CLASS_NAME,
            "before:pointer-events-none before:absolute before:inset-y-0 before:left-1/2 before:w-px before:-translate-x-1/2 before:bg-[var(--color-border)] before:content-[''] after:rounded-none aria-[orientation=vertical]:after:inset-y-0",
            (compact || !navigationOpen) && "hidden",
          )}
        />

        <ResizablePanel
          id="preview"
          collapsible
          collapsedSize="0px"
          minSize="160px"
          inert={compact && navigationOpen}
          style={{ overflow: "hidden" }}
          className={cn("h-full min-h-0 min-w-0", compact && "absolute inset-0", compact && navigationOpen && "invisible")}
        >
          {previewRelativePath ? (
            <PreviewPane
              rootPath={rootPath}
              relativePath={previewRelativePath}
              workspaceName={workspaceName}
              headerContainer={headerContainer}
              onClose={() => {
                pendingFocus.current = "tree";
                onClosePreview();
              }}
              previewPatch={previewPatch ?? null}
            />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 p-4 text-center text-ui-base text-[var(--color-foreground-subtle)]">
              <FolderOpen className="size-6 text-[var(--color-foreground-subtlest)]" strokeWidth={1.6} />
              <span>{t("fileManager.empty")}</span>
            </div>
          )}
        </ResizablePanel>
      </ResizablePanelGroup>
    </div>
  );
}
