/**
 * 时间线滚动请求通道（模块级作用域，单窗口单实例）。
 *
 * 为什么需要它：composer 在 `bottomDock` 里、时间线滚动器在 `ConversationTimeline`
 * 里，两者之间没有再套一层 context。用户按发送后要把视口拉回最新
 * （ZCode `SessionPane.focusTimelineToLatest` → `timelineScrollToBottomRef` 同职责），
 * 而"要不要拉"由 `promptScrollFocusPolicy` 决定。
 *
 * 只暴露 `request()` 与 `subscribe()`：请求方不需要知道谁在听，
 * 订阅方（时间线）负责在卸载时退订。
 */
type Listener = (sessionId: string) => void;

const listeners = new Set<Listener>();

export const timelineScrollRequests = {
  /** 请求当前挂载的时间线贴底。没有订阅者时静默丢弃。 */
  request(sessionId: string): void {
    for (const listener of [...listeners]) listener(sessionId);
  },

  subscribe(listener: Listener): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};
