import { useEffect, useRef, useState } from "react";
import { Archive, LoaderCircle, Pin } from "lucide-react";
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
  pinned = false,
  highlighted = false,
  onTogglePin,
  archiveConfirming = false,
  archiveDisabledReason,
  attentionBadge,
  onClick,
  onDoubleClick,
  onContextMenu,
  onArchive,
}: {
  title: string;
  /** timeline 必需；default 变体不使用。 */
  workspaceLabel?: string;
  timeLabel: string;
  active?: boolean;
  status?: TaskStatus;
  variant?: "default" | "timeline";
  /** 已置顶任务：左侧槽画 Pin 标记（与状态点互斥：状态优先，见 TaskStatusIndicator）。 */
  pinned?: boolean;
  /** 命令中心搜索定位高亮（1.2s 闪烁）；重复定位由宿主换 key 重播。 */
  highlighted?: boolean;
  /** 行内置顶切换（hover 时在左侧槽出现 Pin 钮，照 ZCode `TaskListItem`）。 */
  onTogglePin?(): void;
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
  // timeline 元信息与第二行同为基字号（ZCode 第二行容器 text-ui-base，元信息 span
  // 不降字号）；default 变体元信息是 text-ui-sm。字号分流见下方两处用法。
  // 元信息显隐照 ZCode `shouldSuppressWorkspaceTaskMetadata`：
  // hover/focus 时隐藏（动作组顶替），归档确认态同样隐藏——
  // 用 CSS 组合而非状态，行为等价且不随 hover 抖动重排。
  const metaClassName = cn(
    "flex shrink-0 items-center text-[var(--color-foreground-subtle)]",
    variant === "timeline" ? "gap-1.5" : "gap-1",
    "group-hover/task-row:hidden group-focus-within/task-row:hidden",
  );

  const rowClassName = cn(
    "group/task-row relative flex w-full min-w-0 cursor-pointer rounded-lg text-left transition-[background-color,border-color,box-shadow]",
    // 搜索定位高亮由宿主通过 highlighted prop 传入（动画类名在 styles.css）；
    // key 变化时重挂载重播（nonce 递增），同会话重复定位也闪。
    highlighted && "task-search-result-highlight",
    variant === "timeline"
      ? "items-start gap-2 py-1.5 pl-2.5 pr-1"
      : "items-center gap-2 py-1 pl-2.5 pr-1",
    active
      ? "bg-[var(--color-selected)]"
      : "hover:bg-[var(--color-surface-hover)]",
  );

  return (
    <div
      data-task-row-root=""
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
      {/* leading 槽（照 ZCode `TaskListItem`）：状态指示与 Pin 钮同槽互斥——
          hover/focus 时 Pin 钮替换状态指示（触屏端例外：状态优先，Pin 不接管），
          已置顶任务常显 Pin。loading 转圈转的是外层 span 不是 SVG 本身。 */}
      <span
        className={cn(
          "relative flex size-4 shrink-0 items-center justify-center",
          variant === "timeline" && "mt-0.5",
        )}
      >
        {/* 状态指示与 Pin 同槽互斥（照 ZCode `shouldRenderPinAction`）：
            置顶常显 Pin（状态优先仍画点）、hover/focus 时 Pin 钮顶替状态指示。
            触屏端状态优先（ZCode `isHoverNone` 时不接管 leading 槽）。 */}
        <span
          aria-hidden="true"
          className={cn(
            "flex size-4 items-center justify-center transition-opacity",
            status === "loading" && "animate-spin",
            onTogglePin &&
              (pinned
                ? "group-hover/task-row:hidden"
                : "group-hover/task-row:hidden group-focus-within/task-row:hidden [@media(hover:none)]:flex"),
          )}
        >
          <TaskStatusIndicator status={status} />
        </span>
        {onTogglePin ? (
          <button
            type="button"
            aria-label={pinned ? t("taskList.unpin") : t("taskList.pin")}
            title={pinned ? t("taskList.unpin") : t("taskList.pin")}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onTogglePin();
            }}
            onMouseDown={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            className={cn(
              "inline-flex size-4 min-w-0 items-center justify-center rounded-sm p-0 text-[var(--color-foreground-subtle)] transition-colors hover:text-[var(--color-foreground)]",
              !pinned &&
                "hidden group-hover/task-row:inline-flex group-focus-within/task-row:inline-flex [@media(hover:none)]:hidden",
              pinned &&
                "group-hover/task-row:inline-flex group-focus-within/task-row:inline-flex",
            )}
          >
            <Pin className="size-4" strokeWidth={1.8} />
          </button>
        ) : null}
      </span>

      {variant === "timeline" ? (
        <span className="relative flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <TaskTitle title={title} />
            {attentionBadge ? <AttentionBadge badge={attentionBadge} /> : null}
          </span>
          {/* 第二行：左 workspace、右「时间 ⇄ 动作」同格替换。 */}
          <span className="flex h-6 min-w-0 items-center justify-between gap-2 text-ui-base text-[var(--color-foreground-subtle)]">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="min-w-0 flex-1 truncate">{workspaceLabel}</span>
            </span>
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
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-2">
            <span className="relative flex h-6 min-w-0 flex-1 flex-wrap items-center gap-1.5">
              <TaskTitle title={title} />
              {attentionBadge ? <AttentionBadge badge={attentionBadge} /> : null}
            </span>
            {!attentionBadge ? (
              <span
                data-task-row-metadata=""
                className={cn("mr-0.5 text-ui-sm", metaClassName)}
              >
                {timeLabel}
              </span>
            ) : null}
            {actionNode}
          </span>
        </span>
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
  const [navigating, setNavigating] = useState(false);
  return (
    <button
      type="button"
      data-slot="badge"
      aria-label={label}
      title={label}
      aria-busy={navigating || undefined}
      disabled={navigating}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        setNavigating(true);
        badge.onOpen();
      }}
      onMouseDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      className="relative inline-flex h-5 shrink-0 items-center justify-center overflow-hidden rounded-full border border-transparent bg-[var(--color-success-surface)] px-2 text-ui-sm font-medium text-[var(--color-success)] disabled:opacity-60"
    >
      <span className="relative whitespace-nowrap">{label}</span>
      {navigating ? (
        <span
          aria-hidden="true"
          className="task-search-result-highlight pointer-events-none absolute inset-0 rounded-full"
        />
      ) : null}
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
    // 旋转由外层 span 的 animate-spin 合成（ZCode 同做法：SVG 自身旋转逐帧重算样式）。
    return (
      <LoaderCircle
        className="size-4 text-[var(--color-foreground-subtle)]"
        strokeWidth={2}
      />
    );
  }
  return null;
}

const MARQUEE_GAP_PX = 24;
const MARQUEE_PIXELS_PER_SECOND = 40;
const MARQUEE_MIN_DURATION_SECONDS = 6;
const MARQUEE_PAUSE_SECONDS = 2;
const MARQUEE_HOVER_DELAY_MS = 1000;
const MARQUEE_MASK_FADE_IN_SECONDS = 0.15;
const RIGHT_FADE_MASK =
  "linear-gradient(to right, black 0, black calc(100% - 1.5rem), transparent 100%)";
const BOTH_EDGES_FADE_MASK =
  "linear-gradient(to right, transparent 0, black 1.5rem, black calc(100% - 1.5rem), transparent 100%)";

function createMaskKeyframe(maskImage: string, offset: number): Keyframe {
  return { maskImage, offset, webkitMaskImage: maskImage } as Keyframe;
}

/**
 * 任务标题溢出走马灯（照 ZCode `TaskTitleOverflowText`）。
 *
 * 溢出以原文副本的真实排版宽度判定；静止时右侧渐隐；行 hover 满 1s 后
 * 以 Web Animations 平移副本呈现全文（24px 间距、40px/s、尾部停 2s），
 * mask 随位移在单/双渐隐间切换；reduced-motion 不滚动。
 * 溢出以副本的 scrollWidth 为准，避免走马灯副本撑大后误判退出。
 */
function TaskTitle({ title }: { title: string }) {
  const viewportRef = useRef<HTMLSpanElement>(null);
  const originalRef = useRef<HTMLSpanElement>(null);
  const trackRef = useRef<HTMLSpanElement>(null);
  const [overflowState, setOverflowState] = useState({
    distance: 0,
    duration: MARQUEE_MIN_DURATION_SECONDS,
    isOverflowing: false,
  });
  const { distance, duration, isOverflowing } = overflowState;

  useEffect(() => {
    const viewport = viewportRef.current;
    const original = originalRef.current;
    if (!viewport || !original) return;

    const update = () => {
      // 以单份标题的真实排版宽度为准，避免走马灯副本撑大 scrollWidth 后无法退出溢出状态。
      const contentWidth = original.scrollWidth;
      const nextIsOverflowing = contentWidth > viewport.clientWidth;
      const nextDistance = nextIsOverflowing ? contentWidth + MARQUEE_GAP_PX : 0;
      const nextDuration = nextIsOverflowing
        ? Math.max(
            MARQUEE_MIN_DURATION_SECONDS,
            nextDistance / MARQUEE_PIXELS_PER_SECOND,
          )
        : MARQUEE_MIN_DURATION_SECONDS;
      setOverflowState((current) =>
        current.isOverflowing === nextIsOverflowing &&
        current.distance === nextDistance &&
        current.duration === nextDuration
          ? current
          : {
              distance: nextDistance,
              duration: nextDuration,
              isOverflowing: nextIsOverflowing,
            },
      );
    };

    update();

    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", update);
      return () => window.removeEventListener("resize", update);
    }

    const resizeObserver = new ResizeObserver(update);
    resizeObserver.observe(viewport);
    resizeObserver.observe(original);
    return () => resizeObserver.disconnect();
  }, [title]);

  useEffect(() => {
    const viewport = viewportRef.current;
    const track = trackRef.current;
    if (
      !isOverflowing ||
      !viewport ||
      !track ||
      typeof track.animate !== "function"
    ) {
      return;
    }

    const reducedMotionQuery =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;
    // 绑整行而非文字节点：鼠标在时间/操作区时同样滚动（照 ZCode）。
    const hoverTarget =
      viewport.closest<HTMLElement>("[data-task-row-root]") ?? viewport;
    let animations: Animation[] = [];
    let startTimer: number | null = null;

    const stopMarquee = () => {
      if (startTimer !== null) {
        window.clearTimeout(startTimer);
        startTimer = null;
      }
      animations.forEach((animation) => animation.cancel());
      animations = [];
    };
    const startMarquee = () => {
      if (reducedMotionQuery?.matches) return;

      stopMarquee();
      const totalDuration = duration + MARQUEE_PAUSE_SECONDS;
      const movementEndOffset = duration / totalDuration;
      const maskFadeInEndOffset = MARQUEE_MASK_FADE_IN_SECONDS / totalDuration;
      const originalTailArrivalTime =
        duration * ((distance - MARQUEE_GAP_PX) / distance);
      const originalTailArrivalOffset = originalTailArrivalTime / totalDuration;
      const animationOptions: KeyframeAnimationOptions = {
        duration: totalDuration * 1000,
        easing: "linear",
        iterations: Infinity,
      };
      const trackAnimation = track.animate(
        [
          { offset: 0, transform: "translate3d(0, 0, 0)" },
          {
            offset: movementEndOffset,
            transform: `translate3d(-${distance}px, 0, 0)`,
          },
          {
            offset: 1,
            transform: `translate3d(-${distance}px, 0, 0)`,
          },
        ],
        animationOptions,
      );
      const maskAnimation = viewport.animate(
        [
          createMaskKeyframe(RIGHT_FADE_MASK, 0),
          createMaskKeyframe(BOTH_EDGES_FADE_MASK, maskFadeInEndOffset),
          createMaskKeyframe(BOTH_EDGES_FADE_MASK, originalTailArrivalOffset),
          createMaskKeyframe(RIGHT_FADE_MASK, originalTailArrivalOffset),
          createMaskKeyframe(RIGHT_FADE_MASK, 1),
        ],
        animationOptions,
      );
      animations = [trackAnimation, maskAnimation];
    };
    const scheduleMarquee = () => {
      if (reducedMotionQuery?.matches) return;
      stopMarquee();
      // 短暂划过不应立即触发：停留满 1 秒才开始（照 ZCode）。
      startTimer = window.setTimeout(() => {
        startTimer = null;
        startMarquee();
      }, MARQUEE_HOVER_DELAY_MS);
    };
    const handleMotionPreferenceChange = (event: MediaQueryListEvent) => {
      if (event.matches) stopMarquee();
    };

    hoverTarget.addEventListener("mouseenter", scheduleMarquee);
    hoverTarget.addEventListener("mouseleave", stopMarquee);
    reducedMotionQuery?.addEventListener("change", handleMotionPreferenceChange);

    return () => {
      hoverTarget.removeEventListener("mouseenter", scheduleMarquee);
      hoverTarget.removeEventListener("mouseleave", stopMarquee);
      reducedMotionQuery?.removeEventListener(
        "change",
        handleMotionPreferenceChange,
      );
      stopMarquee();
    };
  }, [distance, duration, isOverflowing]);

  return (
    <span
      ref={viewportRef}
      className={cn(
        "min-w-0 flex-1 overflow-hidden whitespace-nowrap text-ui-base text-[var(--color-foreground)]",
        isOverflowing &&
          "[mask-image:linear-gradient(to_right,black_calc(100%_-_1.5rem),transparent)] [-webkit-mask-image:linear-gradient(to_right,black_calc(100%_-_1.5rem),transparent)]",
        isOverflowing && "task-title-marquee",
      )}
    >
      <span
        ref={trackRef}
        data-task-title-marquee-track="true"
        className="task-title-marquee-track inline-flex w-max min-w-max items-center gap-6"
      >
        <span ref={originalRef} data-task-title-copy="original" className="shrink-0">
          {title}
        </span>
        {isOverflowing ? (
          <span aria-hidden="true" data-task-title-copy="duplicate" className="shrink-0">
            {title}
          </span>
        ) : null}
      </span>
    </span>
  );
}
