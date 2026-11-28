import type { CSSProperties, KeyboardEvent, MouseEvent } from "react";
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

/**
 * 文件树行。
 *
 * 对齐 ZCode `WorkspaceFileTreeRowView.tsx` 的行骨架：
 * - 28px 行高、`depth*0.75rem` 缩进、选中态用 focused 边框而不是填充底色；
 * - depth > 0 时画层次虚线引导线（1px 重复渐变，上下各延伸 1px）；
 * - 文件行用扩展名材质图标，目录行只留 chevron；
 * - 加载 spinner / 错误图标靠右，颜色与 ZCode 相同。
 * 尚未移植：Git 状态装饰、右键菜单、拖拽到会话、外部编辑器打开。
 */
export function WorkspaceFileTreeRowView({
  row,
  selected,
  style,
  onSelect,
  onToggleDirectory,
  onOpenPreview,
  onKeyDown,
  gitStatus = null,
  directoryGitStatuses = [],
}: {
  row: WorkspaceFileTreeRow;
  selected: boolean;
  style: CSSProperties;
  gitStatus?: WorkspaceFileGitStatus | null;
  directoryGitStatuses?: readonly WorkspaceFileGitStatus[];
  onSelect(relativePath: string): void;
  onToggleDirectory(row: WorkspaceFileTreeRow): void;
  onOpenPreview(row: WorkspaceFileTreeRow): void;
  onKeyDown(
    event: KeyboardEvent<HTMLDivElement>,
    row: WorkspaceFileTreeRow,
  ): void;
}) {
  const isDirectory = row.type === "directory";
  const rowStyle = {
    ...style,
    // 渲染层只负责显示：真实深度来自数据层的物理层级，合并目录已扣掉省略层。
    "--workspace-file-tree-depth": row.depth,
  } as CSSProperties;
  // 引导线上下各延伸 1px；12px 层级步进让最后一条线与当前层级图标之间稳定保留 4px。
  const hierarchyGuideStyle =
    row.depth > 0
      ? {
          width: `calc(${row.depth} * 0.75rem)`,
          backgroundImage:
            "repeating-linear-gradient(to right, transparent 0 calc(0.375rem - 1px), var(--color-border) calc(0.375rem - 1px) 0.375rem, transparent 0.375rem 0.75rem)",
        }
      : null;
  const fileIconSrc = isDirectory
    ? null
    : resolveFileDisplayDescriptor(row.relativePath).fileIconSrc;

  const handleClick = (event: MouseEvent<HTMLDivElement>): void => {
    onSelect(row.relativePath);
    if (event.detail > 1) return;
    if (isDirectory) onToggleDirectory(row);
    else onOpenPreview(row);
  };

  return (
    <div className="absolute left-0 top-0 w-full px-1" style={rowStyle}>
      <div
        role="treeitem"
        aria-expanded={isDirectory ? row.expanded : undefined}
        aria-selected={selected}
        tabIndex={0}
        title={row.relativePath}
        onClick={handleClick}
        onKeyDown={(event) => onKeyDown(event, row)}
        className={cn(
          "relative flex h-7 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-lg border pr-2 py-1 text-left text-ui-base text-[var(--color-foreground)] outline-none transition-[background-color,border-color,box-shadow] select-none",
          "pl-[calc(var(--workspace-file-tree-depth)*0.75rem+0.5rem)]",
          selected
            ? "border-[var(--color-input-border-focused)] bg-transparent hover:bg-[var(--color-surface-hover)]"
            : "border-transparent hover:bg-[var(--color-surface-hover)]",
          "focus-visible:border-[var(--color-border-hover)]",
        )}
      >
        {hierarchyGuideStyle ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute -inset-y-px left-2.5"
            data-workspace-file-tree-hierarchy-guides={row.depth}
            style={hierarchyGuideStyle}
          />
        ) : null}
        {isDirectory ? (
          <span className="flex size-4 shrink-0 items-center justify-center text-[var(--color-foreground-subtle)]">
            <ChevronRight
              aria-hidden="true"
              className={cn(
                "size-3 text-[var(--color-foreground-subtlest)] transition-transform",
                row.expanded && "rotate-90",
              )}
            />
          </span>
        ) : null}
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          {fileIconSrc ? (
            <FileDisplayIcon src={fileIconSrc} className="size-4 shrink-0" />
          ) : null}
          <WorkspaceFileTreeRowName
            name={row.name}
            className="min-w-0 flex-1 truncate"
            slashClassName="mx-1 text-[var(--color-foreground-subtlest)]"
          />
        </span>
        {!isDirectory && gitStatus ? (
          <span
            aria-label={getGitStatusLabel(gitStatus)}
            title={getGitStatusLabel(gitStatus)}
            className={cn(
              "ml-auto shrink-0 font-mono text-ui-base font-bold leading-none",
              getGitStatusTextClassName(gitStatus),
            )}
          >
            {getGitStatusIndicator(gitStatus)}
          </span>
        ) : null}
        {isDirectory && directoryGitStatuses.length > 0 ? (
          <span
            aria-label="●"
            title={directoryGitStatuses.map(getGitStatusLabel).join(", ")}
            className="ml-auto flex shrink-0 items-center"
          >
            <span
              className={cn(
                "size-[7px] rounded-full",
                getGitStatusDotClassName(directoryGitStatuses[0]!),
              )}
            />
          </span>
        ) : null}
        {row.loading ? (
          <LoaderCircle
            className="ml-2 size-3 shrink-0 animate-spin text-[var(--color-foreground-subtlest)]"
            aria-label={t("vela.fileTree.loadingRow")}
          />
        ) : row.error ? (
          <AlertCircle
            className="ml-2 size-3 shrink-0 text-[var(--color-warning)]"
            aria-label={row.error.message}
          />
        ) : null}
      </div>
    </div>
  );
}
