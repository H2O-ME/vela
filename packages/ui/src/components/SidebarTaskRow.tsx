import { LoaderCircle } from "lucide-react";
import { cn } from "../lib/cn.js";

/**
 * 侧栏任务行（timeline 变体），照 ZCode `TaskListItem` 的 `variant="timeline"`：
 *
 * - 左侧固定 16px 状态槽（错误红点 / 运行转圈 / 无状态留空）；
 * - 第一行标题，第二行左侧是 workspace 名、右侧是短相对时间；
 * - 行高由两行内容撑开，圆角 `rounded-lg`，选中 `bg-selected`，hover `bg-surface-hover`。
 *
 * 标题用右侧渐隐而不是省略号：同一列里所有标题的起点与右边界保持一致，
 * 长标题的"被截断"感比省略号弱（ZCode `TaskTitleOverflowText` 的 mask 规则）。
 */
export function SidebarTaskRow({
  title,
  workspaceLabel,
  timeLabel,
  active,
  status,
  onClick,
}: {
  title: string;
  workspaceLabel: string;
  timeLabel: string;
  active?: boolean;
  status?: "error" | "loading" | "none";
  onClick?(): void;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className={cn(
        "group/task-row flex w-full min-w-0 cursor-pointer items-start gap-2 rounded-lg py-1.5 pl-2.5 pr-1 text-left transition-[background-color]",
        active
          ? "bg-[var(--color-selected)]"
          : "hover:bg-[var(--color-surface-hover)]",
      )}
    >
      <span className="relative mt-0.5 flex size-4 shrink-0 items-center justify-center">
        {status === "error" ? (
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--color-danger)]" />
        ) : status === "loading" ? (
          <LoaderCircle
            className="size-4 animate-spin text-[var(--color-foreground-subtle)]"
            strokeWidth={2}
          />
        ) : null}
      </span>

      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 flex-1 overflow-hidden whitespace-nowrap text-ui-base text-[var(--color-foreground)] [mask-image:linear-gradient(to_right,black_calc(100%_-_1.5rem),transparent)] [-webkit-mask-image:linear-gradient(to_right,black_calc(100%_-_1.5rem),transparent)]">
            {title}
          </span>
        </span>

        <span className="flex h-6 min-w-0 items-center justify-between gap-2 text-ui-base text-[var(--color-foreground-subtle)]">
          <span className="min-w-0 truncate">{workspaceLabel}</span>
          <span className="ml-auto flex shrink-0 items-center justify-end gap-1.5">
            <span className="mr-1">{timeLabel}</span>
          </span>
        </span>
      </span>
    </button>
  );
}