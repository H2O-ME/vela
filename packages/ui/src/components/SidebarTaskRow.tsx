import { Archive, LoaderCircle } from "lucide-react";
import { cn } from "../lib/cn.js";
import { t } from "../i18n/messages.js";

type TaskStatus = "error" | "loading" | "none" | "unread";

/**
 * 侧栏任务行，照 ZCode `TaskListItem` 的两个变体逐段对齐。
 *
 * 结构（ZCode `TaskListItem.tsx:686-878`）：
 *
 *   timeline 变体                      default 变体
 *   ├ 第一行：标题                     ├ 单行：[标题 ...] [时间] [动作]
 *   └ 第二行：workspace | [时间][动作]
 *
 * **动作按钮的位置是这次修正的重点**：ZCode 把归档钮放在「时间所在的那个
 * 右侧分组里」，hover 时时间隐藏、按钮在原位顶替（`shouldSuppressWorkspaceTaskMetadata`
 * 同时把 metadata 设成 `hidden`、把 action 挂载出来）。不是把按钮塞到整行
 * 右侧——那样 timeline 变体会跑到标题行上，和 ZCode 差一整行。
 *
 * 左侧 16px 状态槽（错误红点 / 运行转圈 / 未读蓝点 / 留空）与标题 mask 渐隐
 * 都照 ZCode `TaskTitleOverflowText` 同规则。归档是两击确认（首击进确认态、
 * 同位置变成 destructive 的「确认」），行内不放永久删除——ZCode 的永久删除
 * 只在归档管理页。
 */
export interface TaskAttentionBadge {
  /** 等待计数（>1 时显示「等待确认 · N」）。 */
  count: number;
  /** 点角标定位到首个阻塞交互（ZCode 点任务行切会话并打开审批）。 */
  onOpen(): void;
}

export function SidebarTaskRow({
  title,
  workspaceLabel,
  timeLabel,
  active,
  status = "none",
  variant = "timeline",
  archiveConfirming = false,
  archiveDisabledReason,
  attentionBadge,
  onClick,
  onDoubleClick,
  onContextMenu,
  onArchive,
  onCancelArchiveConfirm,
}: {
  title: string;
  /** timeline 必需；default 变体不使用。 */
  workspaceLabel?: string;
  timeLabel: string;
  active?: boolean;
  status?: TaskStatus;
  variant?: "default" | "timeline";
  /** 已点过一次归档，等待二次确认。 */
  archiveConfirming?: boolean;
  /** 非空表示归档不可用（运行中 / 只读），同时作为按钮提示。 */
  archiveDisabledReason?: string;
  /**
   * 阻塞交互角标（照 ZCode `TaskInteractionBadge`）：挂起审批时标题行右侧
   * 显示「等待确认」胶囊，点击直接定位。时间在角标存在时隐藏，
   * 避免「等待确认」与相对时间并排挤压标题（ZCode 同规则）。
   */
  attentionBadge?: TaskAttentionBadge;
  onClick?(): void;
  onDoubleClick?(): void;
  onContextMenu?(event: React.MouseEvent): void;
  onArchive?(): void;
  onCancelArchiveConfirm?(): void;
}) {
  const actionNode = onArchive ? (
    <TaskRowActions
      archiveConfirming={archiveConfirming}
      archiveDisabledReason={archiveDisabledReason}
      onArchive={onArchive}
    />
  ) : null;

  // 确认态时强制常显 metadata 之外的动作区（ZCode 用 `|| isArchiveConfirming`）。
  // hover 时隐藏时间、把位置让给动作钮 —— 两者同格替换，不并排挤压标题。
  const metaClassName = cn(
    "flex shrink-0 items-center gap-1 text-ui-sm text-[var(--color-foreground-subtle)]",
    !archiveConfirming &&
      "group-hover/task-row:hidden group-focus-within/task-row:hidden",
    archiveConfirming && "hidden",
  );

  const rowClassName = cn(
    "group/task-row relative flex w-full min-w-0 cursor-pointer rounded-lg text-left transition-[background-color]",
    variant === "timeline"
      ? "items-start gap-2 py-1.5 pl-2.5 pr-1"
      : "h-8 items-center gap-2 pl-2.5 pr-1",
    active
      ? "bg-[var(--color-selected)]"
      : "hover:bg-[var(--color-surface-hover)]",
  );

  return (
    <div
      role="button"
      tabIndex={0}
      title={title}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        if ((event.target as HTMLElement).closest("[data-task-row-actions]"))
          return;
        event.preventDefault();
        onClick?.();
      }}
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
            {attentionBadge ? <AttentionBadge badge={attentionBadge} /> : null}
          </span>
          {/* 第二行：左 workspace、右「时间 ⇄ 动作」同格替换。 */}
          <span className="flex h-6 min-w-0 items-center justify-between gap-2 text-ui-base text-[var(--color-foreground-subtle)]">
            <span className="min-w-0 truncate">{workspaceLabel}</span>
            <span className="ml-auto flex shrink-0 items-center justify-end gap-1.5">
              {!attentionBadge ? (
                <span data-task-row-metadata="" className={metaClassName}>
                  <span className="mr-1">{timeLabel}</span>
                </span>
              ) : null}
              {actionNode}
            </span>
          </span>
        </span>
      ) : (
        <>
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            <TaskTitle title={title} />
            {attentionBadge ? <AttentionBadge badge={attentionBadge} /> : null}
          </span>
          {!attentionBadge ? (
            <span
              data-task-row-metadata=""
              className={cn("mr-0.5", metaClassName)}
            >
              {timeLabel}
            </span>
          ) : null}
          {actionNode}
        </>
      )}
    </div>
  );
}

/**
 * 行内动作区（ZCode `TaskRowActionButton` + 归档确认态）。
 *
 * 按钮常驻 DOM、靠 `group-hover` 显隐——ZCode 用 state + 条件挂载，
 * 但视觉行为一致（hover / focus 出现，鼠标离开收起且**不取消确认**）。
 */
function TaskRowActions({
  archiveConfirming,
  archiveDisabledReason,
  onArchive,
}: {
  archiveConfirming: boolean;
  archiveDisabledReason?: string;
  onArchive(): void;
}) {
  const label = archiveConfirming ? t("common.confirm") : t("taskList.archive");

  if (archiveConfirming) {
    return (
      <span
        data-task-row-actions=""
        className="flex shrink-0 items-center gap-0.5"
      >
        <button
          type="button"
          aria-label={label}
          title={label}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onArchive();
          }}
          onMouseDown={(event) => event.stopPropagation()}
          className="shrink-0 rounded-lg border border-[var(--color-danger)]/20 bg-[var(--color-danger)] px-2 text-ui-sm font-medium text-white transition-opacity hover:opacity-90"
        >
          {t("common.confirm")}
        </button>
      </span>
    );
  }

  return (
    <span
      data-task-row-actions=""
      className={cn(
        "flex shrink-0 items-center gap-0.5",
        "hidden group-hover/task-row:flex group-focus-within/task-row:flex [@media(hover:none)]:flex",
      )}
    >
      <button
        type="button"
        aria-label={archiveDisabledReason ?? label}
        title={archiveDisabledReason ?? label}
        disabled={Boolean(archiveDisabledReason)}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (archiveDisabledReason) return;
          onArchive();
        }}
        onMouseDown={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-[var(--color-foreground-subtle)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)] disabled:cursor-not-allowed disabled:opacity-40"
      >
        <Archive className="size-3.5" strokeWidth={1.8} />
      </button>
    </span>
  );
}

/**
 * 阻塞交互角标（照 ZCode `TaskInteractionBadge` 的静态分支）。
 *
 * Vela 的阻塞交互只有 permission 一种（无 AskUserQuestion 的自动解决
 * 倒计时），所以只渲染静态「等待确认」胶囊；count>1 时带计数。
 * 点击直接定位首个挂起交互，不切到别的会话去批准错的操作
 * （approvalForCard 对跨会话点选返回 undefined 的纪律由 selectApproval 保证）。
 */
function AttentionBadge({ badge }: { badge: TaskAttentionBadge }) {
  const label =
    badge.count > 1
      ? t("taskList.attentionCount", {
          label: t("taskList.permissionTag"),
          count: String(badge.count),
        })
      : t("taskList.permissionTag");
  return (
    <button
      type="button"
      data-slot="badge"
      aria-label={label}
      title={label}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        badge.onOpen();
      }}
      onMouseDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      className="relative inline-flex h-5 shrink-0 items-center justify-center overflow-hidden rounded-full border border-transparent bg-[var(--color-success-surface)] px-2 text-ui-sm font-medium text-[var(--color-success)]"
    >
      <span className="relative whitespace-nowrap">{label}</span>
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
