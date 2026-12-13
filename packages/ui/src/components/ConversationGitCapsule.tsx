import { useEffect, useRef, useState } from "react";
import { FileDiff } from "lucide-react";
import { useVelaServices, useVelaStore } from "../store/StoreProvider.js";
import { t } from "../i18n/messages.js";
import { cn } from "../lib/cn.js";
import {
  getGitStatusIndicator,
  getGitStatusTextClassName,
  resolveWorkspaceFileGitStatus,
} from "../lib/gitStatus.js";
import { MenuPopover } from "./ui/menu-popover.js";

/**
 * Git 变更胶囊（照 ZCode `ConversationStatusPanel` 的 `StatusCapsule id="git"`）。
 *
 * 挂在 composer 状态行，与计划/活动胶囊同形（h-8 全圆药丸）；有未提交变更才出现
 * （ZCode `canGit` 同判据：是仓库且有变更文件）。文案「N 个文件已更改」+ 状态计数，
 * 展开列出变更文件，点击走 onOpenFilePreview（ZCode gitData.openChange 同职责）。
 *
 * 偏离 ZCode：Vela 的 `git.status` 只返回路径 + porcelain code，没有逐文件
 * +A/−D 行数，因此次级信息显示 M/A/D 状态计数而非增删行数；分支名由
 * ComposerWorkspaceHeader 展示，胶囊不重复。
 */
export function ConversationGitCapsule({
  onOpenFilePreview,
}: {
  onOpenFilePreview?: (relativePath: string) => void;
}) {
  const { gitService } = useVelaServices();
  const rootPath = useVelaStore((state) =>
    state.projects.find((project) => project.id === state.activeProjectId)
      ?.rootPath ?? null,
  );
  const phase = useVelaStore((state) => state.control.phase);
  const [error, setError] = useState<string | null>(null);
  const [files, setFiles] = useState<Array<{ path: string; status: string }>>(
    [],
  );
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setError(null);
    if (!rootPath) {
      setFiles([]);
      return;
    }
    let disposed = false;
    // 项目和阶段变化时查询，流式文字增量不触发 Git 子进程。
    void gitService
      .status({ rootPath })
      .then((result) => {
        if (disposed) return;
        setFiles(result.isRepository ? result.files : []);
      })
      .catch((error: unknown) => {
        if (!disposed) {
          setFiles([]);
          setError(error instanceof Error ? error.message : String(error));
        }
      });
    return () => {
      disposed = true;
    };
  }, [gitService, rootPath, phase]);

  if (error) return <span role="status" title={error} className="max-w-72 truncate text-ui-xs text-[var(--color-foreground-subtle)]">{error}</span>;
  if (files.length === 0) return null;

  // 浮层向上展开（side="top"，照 ZCode ConversationStatusPanel）：胶囊在
  // composer 之上，向下开会直接盖住输入框与队列面板。

  const counts = files.reduce(
    (acc, file) => {
      const kind = resolveWorkspaceFileGitStatus(file.status);
      if (kind === "added" || kind === "untracked") acc.added += 1;
      else if (kind === "deleted") acc.deleted += 1;
      else acc.modified += 1;
      return acc;
    },
    { added: 0, deleted: 0, modified: 0 },
  );

  return (
    <div className="relative flex min-w-0 items-center">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        title={t("chat.capsule.gitTooltip")}
        onClick={() => setOpen((value) => !value)}
        className="flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-[var(--color-border)] bg-[var(--color-input)] px-3 text-ui-base text-[var(--color-foreground)] shadow-[var(--shadow-composer)] backdrop-blur-sm transition-colors hover:bg-[var(--color-surface-hover)]"
      >
        <FileDiff className="size-4 shrink-0 text-[var(--color-foreground-subtle)]" strokeWidth={1.8} />
        <span className="whitespace-nowrap">
          {t("chat.capsule.files", { count: files.length })}
        </span>
        {/* Vela 的 git.status 不含逐文件增删行数，次级信息只能显示状态计数；
            用 A/D 前缀而非 +/−，避免被误读成 diff 行数（ZCode 那里是真实行数）。 */}
        <span className="flex items-center gap-1 text-ui-xs">
          {counts.added > 0 ? (
            <span className="text-[var(--color-git-added)]">A{counts.added}</span>
          ) : null}
          {counts.deleted > 0 ? (
            <span className="text-[var(--color-git-deleted)]">D{counts.deleted}</span>
          ) : null}
        </span>
      </button>

      <MenuPopover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={triggerRef}
        align="center"
        side="top"
        // 尺寸照 ZCode 状态胶囊 PopoverContent：w-80 + 视口宽上限 + 60dvh 高上限。
        className="max-h-[min(60dvh,26rem)] w-80 max-w-[calc(100vw-1.5rem)] overflow-y-auto"
      >
        <div className="px-2 py-1 text-ui-sm text-[var(--color-foreground-subtle)]">
          {t("chat.capsule.gitTitle")}
        </div>
        {files.map((file) => {
          const kind = resolveWorkspaceFileGitStatus(file.status);
          return (
            <button
              key={file.path}
              type="button"
              disabled={!onOpenFilePreview}
              title={file.path}
              onClick={() => {
                setOpen(false);
                onOpenFilePreview?.(file.path);
              }}
              className={cn(
                "flex w-full items-center gap-2 rounded-lg p-2 text-left text-ui-base hover:bg-[var(--color-surface-hover)]",
                "disabled:pointer-events-none",
              )}
            >
              <span
                className={cn(
                  "w-4 shrink-0 font-mono text-ui-xs",
                  kind ? getGitStatusTextClassName(kind) : "",
                )}
              >
                {kind ? getGitStatusIndicator(kind) : "M"}
              </span>
              <span className="min-w-0 flex-1 truncate">{file.path}</span>
            </button>
          );
        })}
      </MenuPopover>
    </div>
  );
}
