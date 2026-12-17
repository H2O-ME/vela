import type { CSSProperties, MouseEvent } from "react";
import { AlertCircle, ChevronRight, LoaderCircle } from "lucide-react";
import { cn } from "../lib/cn.js";
import {
  FileDisplayIcon,
  resolveFileDisplayDescriptor,
} from "../lib/fileDisplay.js";
import {
  getGitStatusDotClassName,
  getGitStatusIndicator,
  getGitStatusLabel,
  getGitStatusTextClassName,
  type WorkspaceFileGitStatus,
} from "../lib/gitStatus.js";
import type { WorkspaceFileTreeRow } from "./model.js";
import { WorkspaceFileTreeRowName } from "./WorkspaceFileTreeRowName.js";
import { t } from "../i18n/messages.js";

export function WorkspaceFileTreeRowView({
  id,
  row,
  selected,
  style,
  onSelect,
  onOpenPreview,
  gitStatus = null,
  directoryGitStatuses = [],
}: {
  id: string;
  row: WorkspaceFileTreeRow;
  selected: boolean;
  style: CSSProperties;
  gitStatus?: WorkspaceFileGitStatus | null;
  directoryGitStatuses?: readonly WorkspaceFileGitStatus[];
  onSelect(relativePath: string): void;
  onOpenPreview(row: WorkspaceFileTreeRow): void;
}) {
  const isDirectory = row.type === "directory";
  // 深目录最多占用行宽的三分之一，给文件名、Git 状态和加载提示留空间。
  const indent = `min(${row.depth * 0.75}rem, 33%)`;
  const fileIconSrc = isDirectory
    ? null
    : resolveFileDisplayDescriptor(row.relativePath).fileIconSrc;

  const handleClick = (event: MouseEvent<HTMLDivElement>): void => {
    onSelect(row.relativePath);
    if (event.detail > 1) return;
    onOpenPreview(row);
  };

  return (
    <div
      id={id}
      role="treeitem"
      aria-level={row.depth + 1}
      aria-expanded={isDirectory ? row.expanded : undefined}
      aria-selected={selected}
      title={row.relativePath}
      onClick={handleClick}
      style={{ ...style, paddingLeft: `calc(${indent} + 0.5rem)` }}
      className={cn(
        "absolute top-0 left-0 flex w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-lg pr-2 text-left text-ui-base select-none transition-colors duration-100",
        selected
          ? "bg-selected font-medium text-selected-foreground group-focus-visible/tree:outline-1 group-focus-visible/tree:-outline-offset-1 group-focus-visible/tree:outline-ring"
          : "text-foreground hover:bg-hover",
      )}
    >
      {row.depth > 0 && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-2.5"
          data-workspace-file-tree-hierarchy-guides={row.depth}
          style={{
            width: indent,
            backgroundImage:
              "repeating-linear-gradient(to right, transparent 0 calc(0.375rem - 1px), var(--color-border) calc(0.375rem - 1px) 0.375rem, transparent 0.375rem 0.75rem)",
          }}
        />
      )}
      {isDirectory ? (
        <ChevronRight
          aria-hidden="true"
          className={cn(
            "size-4 shrink-0 transition-transform duration-150 ease-out",
            !selected && "text-foreground-subtle",
            row.expanded && "rotate-90",
          )}
          strokeWidth={1.8}
        />
      ) : fileIconSrc ? (
        <FileDisplayIcon src={fileIconSrc} className="size-4 shrink-0" />
      ) : null}
      <WorkspaceFileTreeRowName
        name={row.name}
        className="min-w-0 flex-1 truncate"
        slashClassName="mx-0.5 text-[var(--color-foreground-subtlest)]"
      />
      {!isDirectory && gitStatus && (
        <span
          aria-label={getGitStatusLabel(gitStatus)}
          title={getGitStatusLabel(gitStatus)}
          className={cn("shrink-0 font-mono text-ui-caption font-medium", getGitStatusTextClassName(gitStatus))}
        >
          {getGitStatusIndicator(gitStatus)}
        </span>
      )}
      {isDirectory && directoryGitStatuses.length > 0 && (
        <span
          aria-label={directoryGitStatuses.map(getGitStatusLabel).join(", ")}
          title={directoryGitStatuses.map(getGitStatusLabel).join(", ")}
          className={cn("size-1.5 shrink-0 rounded-full", getGitStatusDotClassName(directoryGitStatuses[0]!))}
        />
      )}
      {row.loading ? (
        <LoaderCircle
          className="size-3.5 shrink-0 animate-spin text-[var(--color-foreground-subtle)]"
          aria-label={t("vela.fileTree.loadingRow")}
        />
      ) : row.error ? (
        <AlertCircle
          className="size-3.5 shrink-0 text-[var(--color-warning)]"
          aria-label={row.error.message}
        />
      ) : null}
    </div>
  );
}
