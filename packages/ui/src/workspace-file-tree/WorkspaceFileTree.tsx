import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import { AlertCircle, Files, LoaderCircle, Search } from "lucide-react";
import { cn } from "../lib/cn.js";
import { useVelaServices } from "../store/StoreProvider.js";
import { FileDisplayIcon, resolveFileDisplayDescriptor } from "../lib/fileDisplay.js";
import {
  getGitStatusIndicator,
  getGitStatusLabel,
  getGitStatusTextClassName,
  type WorkspaceGitStatusIndex,
} from "../lib/gitStatus.js";
import {
  areWorkspaceRelativePathsEqual,
  getWorkspaceDirectoryChildDepth,
  getWorkspaceParentDirectory,
  type WorkspaceFileTreeRow,
} from "./model.js";
import { useWorkspaceFileTreeData } from "./useWorkspaceFileTreeData.js";
import { WorkspaceFileTreeRowView } from "./WorkspaceFileTreeRowView.js";
import { WorkspaceFileTreeToolbar } from "./WorkspaceFileTreeToolbar.js";
import { t } from "../i18n/messages.js";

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
  const inputRef = useRef<HTMLInputElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const query = searchQuery.trim().toLowerCase();

  // 与 composer 的 @ 引用共用 listWorkspaceFiles，首次输入时才拉索引。
  useEffect(() => {
    if (!query || fileIndex !== null || searchLoading) return;
    setSearchLoading(true);
    fileService
      .listWorkspaceFiles({ rootPath })
      .then((result) => setFileIndex(result.files))
      .catch(() => setFileIndex([]))
      .finally(() => setSearchLoading(false));
  }, [fileIndex, fileService, rootPath, searchLoading, query]);

  const searchResults = useMemo(() => {
    if (!query || fileIndex === null) return null;
    return fileIndex.filter((path) => path.toLowerCase().includes(query)).slice(0, 100);
  }, [fileIndex, query]);
  const visibleRows = useMemo(
    () => showChangedOnly
      ? tree.rows.filter((row) => row.type === "directory"
          ? (tree.gitStatus.directoryStatuses.get(row.relativePath)?.length ?? 0) > 0
          : tree.gitStatus.fileStatus.has(row.relativePath))
      : tree.rows,
    [showChangedOnly, tree.gitStatus, tree.rows],
  );

  useEffect(() => {
    if (activePreviewRelativePath) setSelectedPath(activePreviewRelativePath);
  }, [activePreviewRelativePath]);

  function openRow(row: WorkspaceFileTreeRow) {
    if (row.type !== "directory") {
      onOpenPreview(row.relativePath);
      return;
    }
    const representedPaths = row.compactedPaths ?? [row.relativePath];
    tree.setExpandedPaths((current) => {
      const next = new Set(current);
      // 与渲染使用同一组路径，合并目录只需一次点击即可收起。
      if (representedPaths.some((path) => current.has(path))) {
        for (const path of representedPaths) next.delete(path);
      } else {
        next.add(row.relativePath);
      }
      return next;
    });
    if (!row.expanded) {
      void tree.loadDirectory(row.relativePath, getWorkspaceDirectoryChildDepth(row.relativePath));
    }
  }

  const rootLoaded = tree.loadedDirectoryPaths.has("");
  const rootError = rootLoaded ? null : tree.errorByDirectory.get("");
  const title = workspaceName?.trim() || t("fileManager.title");

  return (
    <section className="flex h-full min-h-0 min-w-0 flex-col gap-1 text-[var(--color-foreground)]">
      <WorkspaceFileTreeToolbar
        rootPath={rootPath}
        title={title}
        inputRef={inputRef}
        searchQuery={searchQuery}
        onSearch={setSearchQuery}
        onEnterResults={() => {
          const selector = query ? "button" : '[role="tree"]';
          contentRef.current?.querySelector<HTMLElement>(selector)?.focus();
        }}
        hasChanges={tree.gitStatus.fileStatus.size > 0}
        showChangedOnly={showChangedOnly}
        onToggleFilter={() => setShowChangedOnly((value) => !value)}
        refreshing={tree.refreshing || tree.loadingDirectoryPaths.has("")}
        onRefresh={() => void tree.refreshLoadedDirectories()}
      />
      <div ref={contentRef} className="flex min-h-0 min-w-0 flex-1 flex-col px-1 pb-1">
        {query && (
          searchResults === null ? (
            <Notice icon={<LoaderCircle className="size-4 animate-spin" />} title={t("vela.fileTree.loading")} />
          ) : searchResults.length === 0 ? (
            <Notice icon={<Search className="size-4" />} title={t("workspaceFileTree.searchEmpty")} />
          ) : (
            <SearchResults
              key={query}
              paths={searchResults}
              selectedPath={selectedPath}
              gitStatus={tree.gitStatus}
              onOpenPreview={onOpenPreview}
              onReturn={(clear) => {
                if (clear) setSearchQuery("");
                inputRef.current?.focus();
              }}
            />
          )
        )}
        <div className={cn("min-h-0 min-w-0 flex-1 overflow-hidden", query && "hidden")}>
          {rootError ? (
            <Notice icon={<AlertCircle className="size-4" />} title={t("vela.fileTree.readError")} description={rootError.message} />
          ) : !rootLoaded ? (
            <Notice icon={<LoaderCircle className="size-4 animate-spin" />} title={t("vela.fileTree.loading")} />
          ) : visibleRows.length === 0 ? (
            <Notice icon={<Files className="size-4" />} title={t(showChangedOnly ? "vela.fileTree.noChangedFiles" : "vela.fileTree.empty")} />
          ) : (
            <VirtualTree
              title={title}
              rows={visibleRows}
              selectedPath={selectedPath}
              gitStatus={tree.gitStatus}
              onSelect={setSelectedPath}
              onOpen={openRow}
            />
          )}
        </div>
      </div>
    </section>
  );
}

function VirtualTree({
  title,
  rows,
  selectedPath,
  gitStatus,
  onSelect,
  onOpen,
}: {
  title: string;
  rows: WorkspaceFileTreeRow[];
  selectedPath: string | null;
  gitStatus: WorkspaceGitStatusIndex;
  onSelect(path: string): void;
  onOpen(row: WorkspaceFileTreeRow): void;
}) {
  const treeId = useId();
  const scrollRef = useRef<HTMLDivElement>(null);
  const selectedIndex = useMemo(() => {
    if (!selectedPath) return -1;
    return rows.findIndex((row) => areWorkspaceRelativePathsEqual(selectedPath, row.relativePath)
      || row.compactedPaths?.includes(selectedPath));
  }, [rows, selectedPath]);
  const activeIndex = Math.max(0, selectedIndex);
  // DOM 焦点留在树上，即使 Home/End 跳出虚拟窗口也不会落到 body。
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT_PX,
    overscan: 12,
    rangeExtractor: (range) => {
      const indexes = defaultRangeExtractor(range);
      if (activeIndex < indexes[0]!) indexes.unshift(activeIndex);
      else if (activeIndex > indexes[indexes.length - 1]!) indexes.push(activeIndex);
      return indexes;
    },
  });

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const row = rows[activeIndex];
    if (!row) return;
    let next = activeIndex;
    switch (event.key) {
      case "ArrowUp": next--; break;
      case "ArrowDown": next++; break;
      case "Home": next = 0; break;
      case "End": next = rows.length - 1; break;
      case "ArrowRight":
        if (row.type !== "directory") return;
        if (!row.expanded) onOpen(row);
        else if (rows[next + 1]?.depth === row.depth + 1) next++;
        break;
      case "ArrowLeft":
        if (row.type === "directory" && row.expanded) onOpen(row);
        else if (row.depth > 0) {
          while (next > 0 && rows[next]!.depth >= row.depth) next--;
        }
        break;
      case "Enter":
      case " ":
        event.preventDefault();
        if (!event.repeat) onOpen(row);
        return;
      default: return;
    }
    event.preventDefault();
    const nextRow = rows[next];
    if (nextRow && next !== activeIndex) {
      onSelect(nextRow.relativePath);
      virtualizer.scrollToIndex(next, { align: "auto" });
    }
  }

  return (
    <div
      ref={scrollRef}
      role="tree"
      tabIndex={0}
      aria-label={title}
      aria-activedescendant={`${treeId}-${activeIndex}`}
      onKeyDown={handleKeyDown}
      onFocus={(event) => {
        // 鼠标按下会先聚焦容器，不在 click 之前把光标下的行滚走。
        if (!event.currentTarget.matches(":focus-visible")) return;
        if (selectedIndex < 0 && rows[0]) onSelect(rows[0].relativePath);
        virtualizer.scrollToIndex(activeIndex, { align: "auto" });
      }}
      className="group/tree h-full min-h-0 min-w-0 overflow-y-auto overflow-x-hidden outline-none"
    >
      <div role="presentation" className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((item) => {
          const row = rows[item.index];
          if (!row) return null;
          return (
            <WorkspaceFileTreeRowView
              key={row.relativePath}
              id={`${treeId}-${item.index}`}
              row={row}
              selected={selectedIndex === item.index}
              style={{ height: item.size, transform: `translateY(${item.start}px)` }}
              onSelect={onSelect}
              onOpenPreview={onOpen}
              gitStatus={gitStatus.fileStatus.get(row.relativePath)}
              directoryGitStatuses={gitStatus.directoryStatuses.get(row.relativePath)}
            />
          );
        })}
      </div>
    </div>
  );
}

function SearchResults({ paths, selectedPath, gitStatus, onOpenPreview, onReturn }: {
  paths: string[];
  selectedPath: string | null;
  gitStatus: WorkspaceGitStatusIndex;
  onOpenPreview(relativePath: string): void;
  onReturn(clear: boolean): void;
}) {
  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
      {paths.map((relativePath, index) => {
        const status = gitStatus.fileStatus.get(relativePath);
        const directory = getWorkspaceParentDirectory(relativePath);
        const selected = !!selectedPath && areWorkspaceRelativePathsEqual(selectedPath, relativePath);
        return (
          <button
            key={relativePath}
            type="button"
            title={relativePath}
            tabIndex={index === 0 ? 0 : -1}
            aria-current={selected || undefined}
            onClick={() => onOpenPreview(relativePath)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
              const button = event.currentTarget;
              if (event.key === "Escape") onReturn(true);
              else if (event.key === "ArrowUp" && index === 0) onReturn(false);
              else if (event.key === "ArrowUp") (button.previousElementSibling as HTMLElement | null)?.focus();
              else if (event.key === "ArrowDown") (button.nextElementSibling as HTMLElement | null)?.focus();
              else return;
              event.preventDefault();
              event.stopPropagation();
            }}
            className={cn(
              "flex min-h-7 w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1 text-left transition-colors duration-100 focus-visible:-outline-offset-2",
              selected ? "bg-selected text-selected-foreground" : "hover:bg-hover",
            )}
          >
            <FileDisplayIcon src={resolveFileDisplayDescriptor(relativePath).fileIconSrc} className="size-4 shrink-0" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-ui-base">{relativePath.split("/").at(-1)}</span>
              {directory && <span className="block truncate font-mono text-ui-sm text-[var(--color-foreground-subtle)]">{directory}</span>}
            </span>
            {status && (
              <span title={getGitStatusLabel(status)} className={cn("shrink-0 font-mono text-ui-caption font-medium", getGitStatusTextClassName(status))}>
                {getGitStatusIndicator(status)}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function Notice({ icon, title, description }: { icon: ReactNode; title: string; description?: string }) {
  return (
    <div role="status" className="flex max-h-full flex-col items-center gap-2 overflow-auto px-3 py-4 text-center text-[var(--color-foreground-subtle)]">
      {icon}
      <span className="text-ui-base">{title}</span>
      {description && <span className="max-w-full text-ui-caption [overflow-wrap:anywhere] select-text">{description}</span>}
    </div>
  );
}
