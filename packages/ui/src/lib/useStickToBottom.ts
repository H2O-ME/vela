import { useCallback, useLayoutEffect, useRef, useState } from "react";
import {
  anchorActionAfterContentChange,
  initialFollowing,
  isScrollAtBottom,
  reconcileFollowingForContentAnchor,
  timelineKeyboardScrollIntent,
  timelineTouchScrollIntent,
  timelineWheelScrollIntent,
  type TimelineUserScrollIntent,
} from "./timelineScrollAnchor.js";
import {
  canReleasePendingScrollRestore,
  readChatSessionScrollMemoryState,
  resolveChatSessionScrollRestoreTop,
  saveChatSessionScrollMemoryState,
  type ChatSessionScrollMemoryState,
} from "./chatSessionScrollMemory.js";

const CONTENT_WIDTH_RESIZE_SETTLE_MS = 120;
const USER_SCROLL_INTENT_TTL_MS = 1200;

/** 思考、工具输出、输入区和候选框都可能有独立的滚动视口。 */
function handledByNestedScroll(event: Event, root: HTMLElement, up: boolean) {
  for (const node of event.composedPath()) {
    if (node === root) break;
    if (!(node instanceof HTMLElement)) continue;
    if (node.getAttribute("role") === "listbox") return true;
    if (node.scrollHeight <= node.clientHeight) continue;
    const style = getComputedStyle(node);
    if (style.overflowY !== "auto" && style.overflowY !== "scroll") continue;
    if (style.overscrollBehaviorY !== "auto" || (up ? node.scrollTop > 0 : !isScrollAtBottom(node, 1))) return true;
  }
  return false;
}

/** 行提交、异步排版及输入区尺寸变化都通过同一份 following 判定贴底。 */
export function useStickToBottom(memoryKey: string | null) {
  const ref = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(initialFollowing());
  const [following, setFollowing] = useState(initialFollowing);
  const contentWidthChangingRef = useRef(false);
  const pendingRestore = useRef<ChatSessionScrollMemoryState | null>(null);
  const intent = useRef<TimelineUserScrollIntent>("none");
  const intentAt = useRef(0);
  const lastTop = useRef(0);
  const commitFollowing = useCallback((next: boolean) => {
    if (stickRef.current === next) return;
    stickRef.current = next;
    setFollowing(next);
  }, []);

  const remember = useCallback((element: HTMLElement) => {
    if (pendingRestore.current || !memoryKey || !element.clientHeight) return;
    saveChatSessionScrollMemoryState(memoryKey, {
      scrollTop: element.scrollTop, scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight, wasPinnedToBottom: stickRef.current, updatedAt: Date.now(),
    });
  }, [memoryKey]);

  const releaseFollowing = useCallback(() => {
    pendingRestore.current = null;
    intent.current = "none";
    commitFollowing(false);
    if (ref.current) remember(ref.current);
  }, [commitFollowing, remember]);

  const scrollToBottom = useCallback(() => {
    const element = ref.current;
    if (!element) return;
    pendingRestore.current = null;
    intent.current = "none";
    commitFollowing(true);
    element.scrollTop = element.scrollHeight;
    lastTop.current = element.scrollTop;
    remember(element);
  }, [commitFollowing, remember]);

  const syncContent = useCallback(() => {
    const element = ref.current;
    if (!element || !element.clientHeight) return;
    const saved = pendingRestore.current;
    if (saved) {
      if (canReleasePendingScrollRestore(saved, element)) {
        pendingRestore.current = null;
        element.scrollTop = resolveChatSessionScrollRestoreTop(saved, element);
        lastTop.current = element.scrollTop;
      }
      return;
    }
    // 滚轮事件比 scroll 事件早到一帧，先把阅读权交还给用户。
    const current = performance.now() - intentAt.current < USER_SCROLL_INTENT_TTL_MS ? intent.current : "none";
    const pinned = reconcileFollowingForContentAnchor({
      following: stickRef.current, metrics: element, lastObservedScrollTop: lastTop.current,
      userScrollIntent: current === "towardBottom" ? "none" : current,
    });
    commitFollowing(pinned);
    if (anchorActionAfterContentChange(pinned, contentWidthChangingRef.current) !== "stickToBottom") return;
    if (!isScrollAtBottom(element, 1)) element.scrollTop = element.scrollHeight;
    lastTop.current = element.scrollTop;
  }, [commitFollowing]);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const saved = readChatSessionScrollMemoryState(memoryKey);
    pendingRestore.current = saved?.wasPinnedToBottom === false ? saved : null;
    intent.current = "none";
    commitFollowing(!pendingRestore.current);
    if (pendingRestore.current) element.scrollTop = 0;
    syncContent();
    lastTop.current = element.scrollTop;

    let touchY: number | undefined;
    let dragging = false;
    const mark = (direction: TimelineUserScrollIntent, event: Event) => {
      if (direction === "none" || element.scrollHeight <= element.clientHeight ||
          handledByNestedScroll(event, element, direction === "awayFromBottom")) return;
      intent.current = direction;
      intentAt.current = performance.now();
      pendingRestore.current = null;
      if (direction === "awayFromBottom") commitFollowing(false);
      else if (direction === "towardBottom" && isScrollAtBottom(element, 1)) {
        intent.current = "none";
        commitFollowing(true);
      }
    };
    const wheel = (event: WheelEvent) => {
      if (!event.defaultPrevented && !event.ctrlKey) mark(timelineWheelScrollIntent(event.deltaY), event);
    };
    const key = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.defaultPrevented || event.isComposing || (event.key === " " && target?.closest("button"))) return;
      mark(timelineKeyboardScrollIntent({
        key: event.key, shiftKey: event.shiftKey,
        editableTarget: !!target?.closest('textarea,input,select,[contenteditable="true"]'),
      }), event);
    };
    const touchStart = (event: TouchEvent) => { touchY = event.touches[0]?.clientY; };
    const touchMove = (event: TouchEvent) => {
      const next = event.touches[0]?.clientY;
      if (touchY !== undefined && next !== undefined) mark(timelineTouchScrollIntent(touchY, next), event);
      touchY = next;
    };
    const pointerDown = (event: PointerEvent) => {
      if (event.target !== element || event.pointerType === "touch") return;
      dragging = true;
      mark("unknown", event);
    };
    const pointerUp = () => { dragging = false; };
    // 展开的是正在阅读的详情。布局落定后若仍在底部继续跟随，否则保留点击位置。
    let disclosureFrame = 0;
    const disclosure = (event: MouseEvent) => {
      const trigger = event.target instanceof Element && event.target.closest('.summary-hover-text[aria-expanded]');
      if (!trigger || pendingRestore.current) return;
      if (trigger.getAttribute("aria-expanded") === "false") {
        intent.current = "none";
        stickRef.current = false;
      }
      cancelAnimationFrame(disclosureFrame);
      disclosureFrame = requestAnimationFrame(() => {
        if (pendingRestore.current || intent.current === "awayFromBottom") return;
        const next = isScrollAtBottom(element, 1);
        stickRef.current = next;
        setFollowing(next);
        remember(element);
      });
    };
    const scroll = () => {
      const top = element.scrollTop;
      const direction = dragging ? "unknown" : performance.now() - intentAt.current < USER_SCROLL_INTENT_TTL_MS ? intent.current : "none";
      if (direction !== "none" && !pendingRestore.current && top !== lastTop.current) {
        if (top < lastTop.current && direction !== "towardBottom") commitFollowing(false);
        else if (top > lastTop.current && direction !== "awayFromBottom") commitFollowing(isScrollAtBottom(element));
        if (stickRef.current && !dragging) intent.current = "none";
      }
      lastTop.current = top;
      remember(element);
    };
    element.addEventListener("click", disclosure, true);
    element.addEventListener("wheel", wheel, { passive: true });
    element.addEventListener("touchstart", touchStart, { passive: true });
    element.addEventListener("touchmove", touchMove, { passive: true });
    element.addEventListener("keydown", key, true);
    element.addEventListener("pointerdown", pointerDown);
    window.addEventListener("pointerup", pointerUp);
    window.addEventListener("pointercancel", pointerUp);
    element.addEventListener("scroll", scroll, { passive: true });

    let width = element.clientWidth;
    let settle: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => {
      if (!element.clientWidth) return;
      if (element.clientWidth !== width) {
        width = element.clientWidth;
        contentWidthChangingRef.current = true;
        clearTimeout(settle);
        settle = setTimeout(() => {
          contentWidthChangingRef.current = false;
          syncContent();
        }, CONTENT_WIDTH_RESIZE_SETTLE_MS);
        // 宽度变化期间内容行高会连续重排，不逐帧读写 scrollTop；settle 后一次贴底。
        return;
      }
      if (contentWidthChangingRef.current) return;
      syncContent();
    });
    observer.observe(element);
    if (contentRef.current) observer.observe(contentRef.current);
    return () => {
      observer.disconnect();
      clearTimeout(settle);
      contentWidthChangingRef.current = false;
      cancelAnimationFrame(disclosureFrame);
      element.removeEventListener("click", disclosure, true);
      element.removeEventListener("wheel", wheel);
      element.removeEventListener("touchstart", touchStart);
      element.removeEventListener("touchmove", touchMove);
      element.removeEventListener("keydown", key, true);
      element.removeEventListener("pointerdown", pointerDown);
      window.removeEventListener("pointerup", pointerUp);
      window.removeEventListener("pointercancel", pointerUp);
      element.removeEventListener("scroll", scroll);
    };
  }, [memoryKey, commitFollowing, remember, syncContent]);

  // 只有内容实际变高时 ResizeObserver 才需要贴底。同一行内追加文字不触发布局读取。
  return { ref, contentRef, following, stickRef, contentWidthChangingRef, scrollToBottom, releaseFollowing };
}
