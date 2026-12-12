/**
 * 滚动锚点纯函数（照 ZCode `v4/timelineScrollAnchor.ts` 宿主化移植）。
 *
 * 贴底 effect 由 scroll 事件驱动 following，但 scroll 事件在滚动发生后的下一帧才
 * 派发：用户上滚（wheel）之后、事件派发之前若落进一个内容 commit（流式 delta、
 * dock 高度变化），贴底 effect 会拿着过期的 following=true 把视口拽回底部，
 * 用户的上滚被整体吞掉。对账规则：在贴底动作之前执行，以 commit 时刻的实时
 * 指标 + 最近一次用户滚动意图裁决跟随权。
 */

export const BOTTOM_ANCHOR_EPSILON_PX = 48;
/** 未观察滚动的判定容差：小于该值的 scrollTop 回退视为亚像素抖动，不算用户上滚。 */
export const UNOBSERVED_SCROLL_EPSILON_PX = 2;
/** 距顶部多近算"到顶"（ZCode `LOAD_OLDER_TRIGGER_PX` 同值）。 */
export const LOAD_OLDER_TRIGGER_PX = 64;
/** 提前拉取视口高度倍数（ZCode `LOAD_OLDER_PREFETCH_VIEWPORTS` 同值）。 */
export const LOAD_OLDER_PREFETCH_VIEWPORTS = 2;

/**
 * 提前补拉阈值：照 ZCode `historyPrefetchTriggerPx`，按视口高度动态放大。
 *
 * 固定 64px 在长会话里会等到"用户真的看到顶部"才请求，翻页会顿一下；
 * 两屏预取让更早历史在用户读到顶之前就位。
 */
export function historyPrefetchTriggerPx(viewportHeight: number): number {
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) {
    return LOAD_OLDER_TRIGGER_PX;
  }
  return Math.max(
    LOAD_OLDER_TRIGGER_PX,
    viewportHeight * LOAD_OLDER_PREFETCH_VIEWPORTS,
  );
}

export type TimelineScrollEventSource = "user" | "programmatic" | "layout";

export type TimelineUserScrollIntent =
  | "none"
  | "awayFromBottom"
  | "towardBottom"
  | "unknown";

export interface TimelineScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

function isAtBottom(
  metrics: TimelineScrollMetrics,
  epsilonPx: number,
): boolean {
  return (
    metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight <= epsilonPx
  );
}

/**
 * 落点是否算"在底部"（ZCode `nextFollowingAfterScroll` 的判定体）。
 *
 * 真实用户滚动之后按落点重判跟随权；这比"方向"更准：滚轮小幅回弹、
 * 惯性滚动收尾都可能停在底部附近，此时应恢复跟随。
 */
export function isScrollAtBottom(
  metrics: TimelineScrollMetrics,
  epsilonPx: number = BOTTOM_ANCHOR_EPSILON_PX,
): boolean {
  return isAtBottom(metrics, epsilonPx);
}

/** wheel 的 deltaY 与 scrollTop 同向：负值阅读更早内容，正值靠近底部。 */
export function timelineWheelScrollIntent(
  deltaY: number,
): TimelineUserScrollIntent {
  if (deltaY < 0) return "awayFromBottom";
  if (deltaY > 0) return "towardBottom";
  return "none";
}

/** touch 手指位移与 scrollTop 反向：手指下移表示阅读更早内容。 */
export function timelineTouchScrollIntent(
  previousClientY: number,
  nextClientY: number,
): TimelineUserScrollIntent {
  if (nextClientY > previousClientY) return "awayFromBottom";
  if (nextClientY < previousClientY) return "towardBottom";
  return "none";
}

/** 键盘滚动意图；输入控件内的光标按键不属于 timeline 滚动。 */
export function timelineKeyboardScrollIntent(input: {
  key: string;
  shiftKey: boolean;
  editableTarget: boolean;
}): TimelineUserScrollIntent {
  if (input.editableTarget) return "none";
  if (
    input.key === "ArrowUp" ||
    input.key === "PageUp" ||
    input.key === "Home"
  ) {
    return "awayFromBottom";
  }
  if (
    input.key === "ArrowDown" ||
    input.key === "PageDown" ||
    input.key === "End"
  ) {
    return "towardBottom";
  }
  if (input.key === " ")
    return input.shiftKey ? "awayFromBottom" : "towardBottom";
  return "none";
}

/**
 * 内容变化 commit 贴底前，对账用户滚动意图：
 * 1. 明确向上滚动 → 立即解除跟随；
 * 2. 没有用户输入 → 原样保持 following（程序化写入导致的 scrollTop 回退不算上滚）；
 * 3. 方向未知或向下 → 落点在底则恢复跟随，明显回退（> epsilon）则解除，其余保持。
 */
export function reconcileFollowingForContentAnchor(input: {
  following: boolean;
  metrics: TimelineScrollMetrics;
  lastObservedScrollTop: number;
  userScrollIntent?: TimelineUserScrollIntent;
  bottomEpsilonPx?: number;
  scrollEpsilonPx?: number;
}): boolean {
  const userScrollIntent = input.userScrollIntent ?? "unknown";
  if (userScrollIntent === "awayFromBottom") return false;
  if (userScrollIntent === "none") return input.following;
  if (
    isAtBottom(input.metrics, input.bottomEpsilonPx ?? BOTTOM_ANCHOR_EPSILON_PX)
  ) {
    return true;
  }
  const unobservedUpscroll =
    input.metrics.scrollTop <
    input.lastObservedScrollTop -
      (input.scrollEpsilonPx ?? UNOBSERVED_SCROLL_EPSILON_PX);
  if (unobservedUpscroll) return false;
  return input.following;
}

/** 会话切换 / 首次绑定：重置为跟随（打开会话定位到最新消息）。 */
export function initialFollowing(): boolean {
  return true;
}

/**
 * 内容变化后是否贴底（照 ZCode `anchorActionAfterContentChange`）。
 *
 * 两个 hold 条件：
 * - 用户已解除跟随：流式增量不能把视口拉回底部；
 * - 内容列宽度正在过渡：重排中的贴底会抖动到错误的落点，等过渡结束再补。
 */
export function anchorActionAfterContentChange(
  following: boolean,
  contentWidthChanging: boolean = false,
): "stickToBottom" | "hold" {
  return following && !contentWidthChanging ? "stickToBottom" : "hold";
}

/** 「回到底部」按钮可见性：仅在解除跟随且确实存在内容时展示。 */
export function shouldShowBackToBottom(
  following: boolean,
  rowCount: number,
): boolean {
  return !following && rowCount > 0;
}

/** scroll 事件是否应触发 loadOlder（到顶 + 可拉 + 非在途；ZCode 同判定）。 */
export function shouldTriggerLoadOlder(input: {
  scrollTop: number;
  canLoadOlder: boolean;
  loadingOlder: boolean;
  triggerPx?: number;
}): boolean {
  return (
    input.canLoadOlder &&
    !input.loadingOlder &&
    input.scrollTop <= (input.triggerPx ?? LOAD_OLDER_TRIGGER_PX)
  );
}

// ── 虚拟化补偿（照 ZCode `timelineScrollAnchor.ts` 后半段） ──

/**
 * virtualizer 动态测高后的滚动补偿裁决。
 * 宽度 resize 会让多条消息在相邻帧分批测高；此时逐条补偿 scrollTop 会形成可见抖动。
 */
export function shouldAdjustVirtualizerForItemSizeChange(input: {
  following: boolean;
  suppressAdjustment: boolean;
  contentWidthChanging: boolean;
  itemEnd: number;
  scrollTop: number;
}): boolean {
  if (
    input.suppressAdjustment ||
    input.following ||
    input.contentWidthChanging
  ) {
    return false;
  }
  return input.itemEnd <= input.scrollTop;
}

export interface PrependVirtualAnchor {
  key: string;
  /** 锚点 measurement 起点相对视口顶部的偏移。 */
  offsetTop: number;
  start: number;
}

/**
 * 同一稳定 key 在 prepend 后需要施加的 scrollTop 修正量。
 * 以触发瞬间保存的视口偏移计算绝对目标，再减实时 scrollTop，
 * 避免把中间位移重复计入。
 */
export function prependVirtualAnchorAdjustment(
  previous: PrependVirtualAnchor,
  next: PrependVirtualAnchor,
  currentScrollTop: number,
): number | null {
  if (previous.key !== next.key) return null;
  if (
    !Number.isFinite(previous.offsetTop) ||
    !Number.isFinite(next.start) ||
    !Number.isFinite(currentScrollTop)
  ) {
    return null;
  }
  return next.start - previous.offsetTop - currentScrollTop;
}

export interface PrependAnchorInput {
  prevFirstRowId: number | null;
  nextFirstRowId: number | null;
  prevTotalSize: number;
  nextTotalSize: number;
}

/**
 * 前插后的 scrollTop 平移量。仅当「首行 rowId 变小」（真前插）时返回正平移；
 * 追加/替换/清空/首帧一律 null（不动滚动位置，交给底部锚定逻辑）。
 */
export function prependScrollAdjustment(
  input: PrependAnchorInput,
): number | null {
  if (input.prevFirstRowId === null || input.nextFirstRowId === null) {
    return null;
  }
  if (input.nextFirstRowId >= input.prevFirstRowId) return null;
  const delta = input.nextTotalSize - input.prevTotalSize;
  return delta > 0 ? delta : null;
}
