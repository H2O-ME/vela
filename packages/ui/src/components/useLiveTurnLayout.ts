import { useLayoutEffect, useRef } from "react";
import type { TurnGroup } from "../lib/turnGroups.js";
import { scopedHeightKey, type TimelineRowHeightCache } from "../lib/timelineRowHeightCache.js";

/** 照 ZCode ConversationTimeline，尾轮按内容自然排版，切入虚拟历史时复用实高。 */
export function useLiveTurnLayout({ sessionKey, sessionLoading, promotingDraft, liveUnit, heightCache, hasBottomDock }: {
  sessionKey: string;
  sessionLoading: boolean;
  promotingDraft: boolean;
  liveUnit: TurnGroup | null;
  heightCache: TimelineRowHeightCache;
  hasBottomDock: boolean;
}) {
  const dockRef = useRef<HTMLDivElement>(null);
  const liveTailRef = useRef<HTMLDivElement>(null);
  const cacheKey = scopedHeightKey(sessionKey, liveUnit?.key);
  const userId = liveUnit?.header?.origin === "backgroundResult" || liveUnit?.header?.origin === "goalContinuation" ? undefined
    : liveUnit?.rows.findLast((row) => row.kind === "userInput")?.rowId;
  const last = liveUnit?.rows.at(-1);
  const replyId = last?.kind === "assistantText" && /\S/u.test(last.text) ? last.rowId : undefined;

  useLayoutEffect(() => {
    const tail = liveTailRef.current;
    const section = tail?.firstElementChild;
    if (!tail || !section || !cacheKey) return;
    const observer = new ResizeObserver(([entry]) => {
      const height = entry?.borderBoxSize[0]?.blockSize ?? section.getBoundingClientRect().height;
      heightCache.set(cacheKey, Math.round(height));
    });
    heightCache.set(cacheKey, Math.round(section.getBoundingClientRect().height));
    observer.observe(section, { box: "border-box" });
    return () => observer.disconnect();
  }, [cacheKey, heightCache]);

  // 只在提交草稿时记下编辑器位置。复用同一输入框，布局一次就位、位移交给合成动画。
  const draftTop = useRef<number | null>(null);
  const firstSend = useRef<string | null>(null);
  useLayoutEffect(() => {
    const editor = dockRef.current?.querySelector<HTMLElement>("[data-composer-shell]");
    if (!editor) return;
    if (sessionKey === "draft") {
      draftTop.current = promotingDraft ? editor.getBoundingClientRect().top : null;
      firstSend.current = null;
      return;
    }
    if (draftTop.current == null) return;
    const offset = draftTop.current - editor.getBoundingClientRect().top;
    draftTop.current = null;
    firstSend.current = sessionKey;
    if (Math.abs(offset) < 2 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const animation = editor.animate([
      { transform: `translateY(${offset}px)` }, { transform: "translateY(0)" },
    ], { duration: 230, easing: "cubic-bezier(.16,1,.3,1)" });
    return () => animation.cancel();
  }, [sessionKey, sessionKey === "draft" && promotingDraft]);

  // 首次快照、切会话和重新挂载不重播。保留已见行号，前插历史不算新消息。
  const previous = useRef<{ sessionKey: string; userId: number; replyId: number; ready: boolean } | null>(null);
  useLayoutEffect(() => {
    const before = previous.current?.sessionKey === sessionKey ? previous.current : null;
    const entering = firstSend.current === sessionKey && userId != null;
    if (entering) firstSend.current = null;
    previous.current = {
      sessionKey, ready: !sessionLoading,
      userId: Math.max(before?.userId ?? -1, userId ?? -1),
      replyId: Math.max(before?.replyId ?? -1, replyId ?? -1),
    };
    const tail = liveTailRef.current;
    if (!tail || !hasBottomDock || (!before?.ready && !entering) || sessionLoading ||
        window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const easing = "cubic-bezier(.16,1,.3,1)";
    if (userId != null && userId > (before?.userId ?? -1)) {
      tail.querySelector(`[data-user-message][data-row-id="${userId}"]`)?.animate([
        { opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "translateY(0)" },
      ], { duration: 190, easing });
    }
    if (replyId != null && replyId > (before?.replyId ?? -1)) {
      tail.querySelector("[data-final-answer] [data-assistant-text]")?.animate([
        { opacity: 0, transform: "translateY(4px)" }, { opacity: 1, transform: "translateY(0)" },
      ], { duration: 200, easing });
    }
  }, [sessionKey, sessionLoading, userId, replyId, hasBottomDock]);
  return { liveTailRef, dockRef };
}
