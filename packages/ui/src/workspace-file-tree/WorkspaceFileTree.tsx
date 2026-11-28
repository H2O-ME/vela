import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  AlertCircle,
  Files,
  ListFilter,
  LoaderCircle,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { Button } from "../components/ui/button.js";
import { cn } from "../lib/cn.js";
import { useVelaServices } from "../store/StoreProvider.js";
import {
  FileDisplayIcon,
  resolveFileDisplayDescriptor,
} from "../lib/fileDisplay.js";
import {
  getGitStatusIndicator,
  getGitStatusTextClassName,
} from "../lib/gitStatus.js";
import {
  areWorkspaceRelativePathsEqual,
  getWorkspaceDirectoryChildDepth,
  type WorkspaceFileTreeRow,
} from "./model.js";
import { useWorkspaceFileTreeData } from "./useWorkspaceFileTreeData.js";
import { WorkspaceFileTreeRowView } from "./WorkspaceFileTreeRowView.js";
import { t } from "../i18n/messages.js";

/**
 * 文件树面板。
 *
 * 结构对齐 ZCode `workspace-file-tree/WorkspaceFileTree.tsx` 的树主体：
 * 固定工具栏 + 虚拟列表 + 目录/文件单击行为 + Enter/左右键。
 *
 * 尚未移植（依赖后续服务能力）：workspace 搜索索引、Git 状态过滤、
 * 吸顶父目录、右键菜单、拖拽到会话、外部编辑器打开。
 */

const ROW_HEIGHT_PX = 28;

export function WorkspaceFileTree({
  rootPath,
  workspaceName,
  activePreviewRelativePath,
  onOpenPreview,
}: {
  rootPath: string;
  workspaceName?: string;
  activePreviewRelativePath?: string | null;
  onOpenPreview(relativePath: string): void;
}) {
  const tree = useWorkspaceFileTreeData({ rootPath });
  const { fileService } = useVelaServices();
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [showChangedOnly, setShowChangedOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [fileIndex, setFileIndex] = useState<string[] | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  // 搜索索引与 composer 的 @ 引用共用 listWorkspaceFiles；首次输入时才拉，
  // 与 ZCode `useWorkspaceFileSearchIndex` 的懒加载一致（不在打开文件树时扫全仓）。
  useEffect(() => {
    if (searchQuery.trim().length === 0 || fileIndex !== null || searchLoading)
      return;
    setSearchLoading(true);
    fileService
      .listWorkspaceFiles({ rootPath })
      .then((result) => setFileIndex(result.files))
      .catch(() => setFileIndex([]))
      .finally(() => setSearchLoading(false));
  }, [fileIndex, fileService, rootPath, searchLoading, searchQuery]);

  const searchResults = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (query.length === 0 || fileIndex === null) return null;
    return fileIndex
      .filter((path) => path.toLowerCase().includes(query))
      .slice(0, 100);
  }, [fileIndex, searchQuery]);
  // 仅变更文件：目录按后代聚合状态保留，文件按自身状态保留；
  // 未展开目录的变更已经计入祖先，因此过滤后仍能一路看到变化的文件。
  const visibleRows = useMemo(
    () =>
      showChangedOnly
        ? tree.rows.filter((row) =>
            row.type === "directory"
              ? (tree.gitStatus.directoryStatuses.get(row.relativePath)
                  ?.length ?? 0) > 0
              : tree.gitStatus.fileStatus.has(row.relativePath),
          )
        : tree.rows,
    [showChangedOnly, tree.gitStatus, tree.rows],
  );
  const virtualizer = useVirtualizer({
    count: visibleRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT_PX,
    overscan: 12,
  });

  useEffect(() => {
    setSelectedPath(null);
  }, [rootPath]);

  // 预览已经打开某个文件时，树里保持同一行选中（例如从别处跳转）。
  useEffect(() => {
    if (activePreviewRelativePath) setSelectedPath(activePreviewRelativePath);
  }, [activePreviewRelativePath]);

  const handleToggleDirectory = useCallback(
    (row: WorkspaceFileTreeRow): void => {
      if (row.type !== "directory") return;
      const representedPaths = row.compactedPaths ?? [row.relativePath];
      tree.setExpandedPaths((current) => {
        const next = new Set(current);
        // 合并行可能只有末段路径在 expandedPaths 里；与渲染使用同一组路径，
        // 否则第一次点击会变成"再展开一次"而不是收起。
        if (representedPaths.some((path) => current.has(path))) {
          for (const path of representedPaths) next.delete(path);
          return next;
        }
        next.add(row.relativePath);
        return next;
      });
      if (!row.expanded) {
        void tree.loadDirectory(
          row.relativePath,
          getWorkspaceDirectoryChildDepth(row.relativePath),
        );
      }
    },
    [tree],
  );

  const handleOpenPreview = useCallback(
    (row: WorkspaceFileTreeRow): void => {
      if (row.type === "directory") {
        handleToggleDirectory(row);
        return;
      }
      onOpenPreview(row.relativePath);
    },
    [handleToggleDirectory, onOpenPreview],
  );

  const handleRowKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>, row: WorkspaceFileTreeRow): void => {
      if (event.key === "Enter") {
        event.preventDefault();
        handleOpenPreview(row);
        return;
      }
      if (event.key === "ArrowRight" && row.type === "directory") {
        event.preventDefault();
        if (!row.expanded) handleToggleDirectory(row);
        return;
      }
      if (
        event.key === "ArrowLeft" &&
        row.type === "directory" &&
        row.expanded
      ) {
        event.preventDefault();
        handleToggleDirectory(row);
      }
    },
    [handleOpenPreview, handleToggleDirectory],
  );

  const rootLoaded = tree.loadedDirectoryPaths.has("");
  const rootLoading = tree.loadingDirectoryPaths.has("");
  const rootError = tree.errorByDirectory.get("") ?? null;
  const blockingRootError = rootLoaded ? null : rootError;
  const showInitialLoading = !rootLoaded && !blockingRootError;
  const title = workspaceName?.trim() || t("fileManager.title");

  return (
    <section className="flex h-full min-h-0 flex-col text-[var(--color-foreground)]">
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-[var(--color-border)] px-2">
        <h3 className="min-w-0 flex-1 truncate text-ui-base font-medium text-[var(--color-foreground-subtle)]">
          {title}
        </h3>
        {tree.gitStatus.fileStatus.size > 0 ? (
          <Button
            variant="ghost"
            size="icon-sm"
            title={t(
              showChangedOnly
                ? "workspaceFileTree.showAllFiles"
                : "workspaceFileTree.showChangedFiles",
            )}
            aria-label={t(
              showChangedOnly
                ? "workspaceFileTree.showAllFiles"
                : "workspaceFileTree.showChangedFiles",
            )}
            aria-pressed={showChangedOnly}
            className={
              showChangedOnly
                ? "bg-[var(--color-selected)] !text-[var(--color-foreground)]"
                : undefined
            }
            onClick={() => setShowChangedOnly((value) => !value)}
          >
            <ListFilter className="size-3.5" strokeWidth={1.8} />
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="icon-sm"
          title={t("vela.fileTree.refresh")}
          aria-label={t("vela.fileTree.refresh")}
          disabled={tree.refreshing}
          onClick={() => void tree.refreshLoadedDirectories()}
        >
          <RefreshCw
            className={cn(
              "size-3.5",
              (tree.refreshing || rootLoading) && "animate-spin",
            )}
            strokeWidth={1.8}
          />
        </Button>
      </div>

      <div className="flex shrink-0 items-center px-2 pb-1">
        <div className="relative min-w-0 flex-1">
          <Search
            className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-[var(--color-foreground-subtlest)]"
            strokeWidth={1.8}
            aria-hidden="true"
          />
          <input
            type="text"
            value={searchQuery}
            aria-label={t("workspaceFileTree.searchLabel")}
            placeholder={t("workspaceFileTree.searchPlaceholder")}
            onChange={(event) => setSearchQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.preventDefault();
              setSearchQuery("");
            }}
            className="h-7 w-full rounded-md border border-transparent bg-transparent pl-7 pr-7 text-ui-base text-[var(--color-foreground)] outline-none placeholder:text-[var(--color-foreground-subtlest)] focus:border-[var(--color-input-border-focused)] focus:bg-[var(--color-input)]"
          />
          {searchQuery.length > 0 ? (
            <button
              type="button"
              aria-label={t("workspaceFileTree.clearSearch")}
              title={t("workspaceFileTree.clearSearch")}
              onClick={() => setSearchQuery("")}
              className="absolute right-1 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded-md text-[var(--color-foreground-subtlest)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)]"
            >
              <X className="size-3" strokeWidth={2} />
            </button>
          ) : null}
        </div>
      </div>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto px-1 py-1">
        {searchResults !== null ? (
          searchResults.length === 0 ? (
            <Notice
              icon={
                searchLoading ? (
                  <LoaderCircle className="size-4 animate-spin" />
                ) : (
                  <Search className="size-4" />
                )
              }
              title={t("workspaceFileTree.searchEmpty")}
            />
          ) : (
            <div className="flex w-full flex-col">
              {searchResults.map((relativePath) => {
                const gitStatus =
                  tree.gitStatus.fileStatus.get(relativePath) ?? null;
                return (
                  <button
                    key={relativePath}
                    type="button"
                    title={relativePath}
                    onClick={() => onOpenPreview(relativePath)}
                    className="flex h-7 w-full min-w-0 items-center gap-1.5 rounded-lg px-2 text-left text-ui-base text-[var(--color-foreground)] transition-colors hover:bg-[var(--color-surface-hover)]"
                  >
                    <FileDisplayIcon
                      src={
                        resolveFileDisplayDescriptor(relativePath).fileIconSrc
                      }
                      className="size-4 shrink-0"
                    />
                    <span className="min-w-0 flex-1 truncate">
                      {relativePath}
                    </span>
                    {gitStatus ? (
                      <span
                        className={cn(
                          "shrink-0 font-mono text-ui-base font-bold leading-none",
                          getGitStatusTextClassName(gitStatus),
                        )}
                      >
                        {getGitStatusIndicator(gitStatus)}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          )
        ) : blockingRootError ? (
          <Notice
            icon={<AlertCircle className="size-4" />}
            title={t("vela.fileTree.readError")}
            description={blockingRootError.message}
          />
        ) : showInitialLoading ? (
          <Notice
            icon={<LoaderCircle className="size-4 animate-spin" />}
            title={t("vela.fileTree.loading")}
          />
        ) : visibleRows.length === 0 ? (
          <Notice
            icon={<Files className="size-4" />}
            title={t(
              showChangedOnly
                ? "vela.fileTree.noChangedFiles"
                : "vela.fileTree.empty",
            )}
          />
        ) : (
          <div
            role="tree"
            aria-label={title}
            className="relative w-full"
            style={{ height: `${virtualizer.getTotalSize()}px` }}
          >
            {virtualizer.getVirtualItems().map((virtualItem) => {
              const row = visibleRows[virtualItem.index];
              if (!row) return null;
              return (
                <WorkspaceFileTreeRowView
                  key={row.relativePath}
                  row={row}
                  selected={
                    selectedPath !== null &&
                    areWorkspaceRelativePathsEqual(
                      selectedPath,
                      row.relativePath,
                    )
                  }
                  style={{
                    height: `${virtualItem.size}px`,
                    transform: `translateY(${virtualItem.start}px)`,
                  }}
                  onSelect={setSelectedPath}
                  onToggleDirectory={handleToggleDirectory}
                  onOpenPreview={handleOpenPreview}
                  onKeyDown={handleRowKeyDown}
                  gitStatus={
                    tree.gitStatus.fileStatus.get(row.relativePath) ?? null
                  }
                  directoryGitStatuses={
                    tree.gitStatus.directoryStatuses.get(row.relativePath) ?? []
                  }
                />
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}

function Notice({
  icon,
  title,
  description,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
}) {
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
      <span className="text-[var(--color-foreground-subtlest)]">{icon}</span>
      <span className="text-ui-base text-[var(--color-foreground-subtle)]">
        {title}
      </span>
      {description ? (
        <span className="max-w-full break-words text-ui-sm text-[var(--color-foreground-subtlest)]">
          {description}
        </span>
      ) : null}
    </div>
  );
}
