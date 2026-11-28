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

export type TimelineScrollEventSource = "user" | "programmatic" | "layout";

export type TimelineUserScrollIntent = "none" | "awayFromBottom" | "towardBottom" | "unknown";

export interface TimelineScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

function isAtBottom(metrics: TimelineScrollMetrics, epsilonPx: number): boolean {
  return metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight <= epsilonPx;
}

/** wheel 的 deltaY 与 scrollTop 同向：负值阅读更早内容，正值靠近底部。 */
export function timelineWheelScrollIntent(deltaY: number): TimelineUserScrollIntent {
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
  if (input.key === "ArrowUp" || input.key === "PageUp" || input.key === "Home") {
    return "awayFromBottom";
  }
  if (input.key === "ArrowDown" || input.key === "PageDown" || input.key === "End") {
    return "towardBottom";
  }
  if (input.key === " ") return input.shiftKey ? "awayFromBottom" : "towardBottom";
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
    input.lastObservedScrollTop - (input.scrollEpsilonPx ?? UNOBSERVED_SCROLL_EPSILON_PX);
  if (unobservedUpscroll) return false;
  return input.following;
}

/** 会话切换 / 首次绑定：重置为跟随（打开会话定位到最新消息）。 */
export function initialFollowing(): boolean {
  return true;
}

/** 「回到底部」按钮可见性：仅在解除跟随且确实存在内容时展示。 */
export function shouldShowBackToBottom(following: boolean, rowCount: number): boolean {
  return !following && rowCount > 0;
}
