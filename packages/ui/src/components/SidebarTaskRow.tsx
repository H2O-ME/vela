import { LoaderCircle } from "lucide-react";
import { cn } from "../lib/cn.js";

type TaskStatus = "error" | "loading" | "none" | "unread";

/**
 * 侧栏任务行，照 ZCode `TaskListItem` 的两个变体：
 *
 * - `timeline`：第一行标题，第二行左侧 workspace 名、右侧短相对时间；
 * - `default`（按项目视图）：单行标题 + 右侧时间。项目已经提供了
 *   workspace 上下文，再重复一次项目名只会让列表变高、信息密度变低。
 *
 * 两个变体共用左侧 16px 状态槽（错误红点 / 运行转圈 / 无状态留空）、
 * 圆角 `rounded-lg`、选中 `bg-selected` 与 hover `bg-surface-hover`。
 * 标题用右侧渐隐而不是省略号：同一列里所有标题的起点与右边界保持一致
 * （ZCode `TaskTitleOverflowText` 的 mask 规则）。
 */
export function SidebarTaskRow({
  title,
  workspaceLabel,
  timeLabel,
  active,
  status = "none",
  variant = "timeline",
  onClick,
  onDoubleClick,
  onContextMenu,
}: {
  title: string;
  /** timeline 必需；default 变体不使用。 */
  workspaceLabel?: string;
  timeLabel: string;
  active?: boolean;
  status?: TaskStatus;
  variant?: "default" | "timeline";
  onClick?(): void;
  onDoubleClick?(): void;
  onContextMenu?(event: React.MouseEvent<HTMLButtonElement>): void;
}) {
  const rowClassName = cn(
    "group/task-row flex w-full min-w-0 cursor-pointer rounded-lg text-left transition-[background-color]",
    variant === "timeline"
      ? "items-start gap-2 py-1.5 pl-2.5 pr-1"
      : "h-8 items-center gap-2 pl-2.5 pr-1.5",
    active
      ? "bg-[var(--color-selected)]"
      : "hover:bg-[var(--color-surface-hover)]",
  );

  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
      className={rowClassName}
    >
      <span
        className={cn(
          "relative flex size-4 shrink-0 items-center justify-center",
          variant === "timeline" && "mt-0.5",
        )}
      >
        <TaskStatusIndicator status={status} />
      </span>

      {variant === "timeline" ? (
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <TaskTitle title={title} />
          </span>
          <span className="flex h-6 min-w-0 items-center justify-between gap-2 text-ui-base text-[var(--color-foreground-subtle)]">
            <span className="min-w-0 truncate">{workspaceLabel}</span>
            <span className="ml-auto flex shrink-0 items-center justify-end gap-1.5">
              <span className="mr-1">{timeLabel}</span>
            </span>
          </span>
        </span>
      ) : (
        <>
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            <TaskTitle title={title} />
          </span>
          <span className="mr-0.5 flex shrink-0 items-center gap-1 text-ui-sm text-[var(--color-foreground-subtle)]">
            {timeLabel}
          </span>
        </>
      )}
    </button>
  );
}

function TaskStatusIndicator({ status }: { status: TaskStatus }) {
  if (status === "error") {
    return (
      <span className="h-1.5 w-1.5 rounded-full bg-[var(--color-danger)]" />
    );
  }
  if (status === "unread") {
    // 7px 蓝点照 ZCode TaskListItem 的 unread indicator（优先级低于 error、
    // 高于 loading；同一槽位只放一个状态）。
    return (
      <span className="size-[7px] rounded-full bg-[var(--color-icon-blue)]" />
    );
  }
  if (status === "loading") {
    return (
      <LoaderCircle
        className="size-4 animate-spin text-[var(--color-foreground-subtle)]"
        strokeWidth={2}
      />
    );
  }
  return null;
}

function TaskTitle({ title }: { title: string }) {
  return (
    <span className="min-w-0 flex-1 overflow-hidden whitespace-nowrap text-ui-base text-[var(--color-foreground)] [mask-image:linear-gradient(to_right,black_calc(100%_-_1.5rem),transparent)] [-webkit-mask-image:linear-gradient(to_right,black_calc(100%_-_1.5rem),transparent)]">
      {title}
    </span>
  );
}
