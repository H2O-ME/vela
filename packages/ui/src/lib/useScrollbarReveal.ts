import { useEffect, type RefObject } from "react";

/** 主面板和 Portal 共用滚动反馈。只有滚动的容器亮起，悬停和拖动由原生滑块处理。 */
/** 用户滚动输入（滚轮/触摸/键盘）的生效窗口；贴底滚动等程序化滚动不触发显色。 */
const USER_SCROLL_INTENT_TTL_MS = 600;

function findScrollableAncestor(target: EventTarget | null): HTMLElement | null {
  let node = target instanceof Element ? target : null;
  while (node && node instanceof HTMLElement) {
    const style = getComputedStyle(node);
    const vertical = style.overflowY === "auto" || style.overflowY === "scroll";
    const horizontal = style.overflowX === "auto" || style.overflowX === "scroll";
    if ((vertical && node.scrollHeight > node.clientHeight) ||
        (horizontal && node.scrollWidth > node.clientWidth)) {
      return node;
    }
    node = node.parentElement;
  }
  return null;
}

/** 主面板和 Portal 共用滚动反馈。只有用户滚动、悬停和拖动才亮起，模型输出等自动滚动不显色。 */
export function useScrollbarReveal(shellRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;
    const doc = shell.ownerDocument;
    const timers = new Map<HTMLElement, number>();
    const animations = new Map<HTMLElement, Animation>();
    const userScrollAt = new Map<HTMLElement, number>();
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let hovered: HTMLElement | null = null;

    function setVisible(element: HTMLElement, visible: boolean) {
      if (element.hasAttribute("data-scrollbar-active") === visible) return;
      const from = getComputedStyle(element).getPropertyValue("--vela-scrollbar-thumb");
      animations.get(element)?.cancel();
      animations.delete(element);
      element.toggleAttribute("data-scrollbar-active", visible);
      if (reducedMotion.matches || !element.isConnected || element === hovered) return;
      const to = visible ? "var(--scrollbar-rest)" : "transparent";
      const fade = element.animate(
        [{ "--vela-scrollbar-thumb": from }, { "--vela-scrollbar-thumb": to }],
        { duration: visible ? 90 : 220, easing: "ease-out" },
      );
      animations.set(element, fade);
      fade.onfinish = () => {
        if (animations.get(element) === fade) animations.delete(element);
      };
    }

    function reveal(element: HTMLElement) {
      setVisible(element, true);
      window.clearTimeout(timers.get(element));
      timers.set(element, window.setTimeout(() => {
        timers.delete(element);
        if (element !== hovered) setVisible(element, false);
      }, 850));
    }

    function markUserScroll(event: Event) {
      const element = findScrollableAncestor(event.target) ?? findScrollableAncestor(doc.activeElement);
      if (element) userScrollAt.set(element, performance.now());
    }

    function onScroll(event: Event) {
      if (!(event.target instanceof HTMLElement)) return;
      const at = userScrollAt.get(event.target);
      // 只有用户刚发起的滚动才亮起；贴底跟随、内容自动滚动不显示滑块。
      if (at === undefined || performance.now() - at > USER_SCROLL_INTENT_TTL_MS) return;
      reveal(event.target);
    }

    function setHovered(next: HTMLElement | null) {
      if (next === hovered) return;
      const last = hovered;
      hovered = next;
      if (last) {
        last.removeAttribute("data-scrollbar-hover");
        reveal(last);
      }
      if (next) {
        next.setAttribute("data-scrollbar-hover", "");
        reveal(next);
      }
    }

    // Chromium 将原生轨道上的指针事件派发给滚动容器本身。只检查目标，
    // 避免鼠标移动时遍历整棵会话树、逐项读取布局或手动推算滑块位置。
    function onPointerMove(event: PointerEvent) {
      const target = event.target;
      if (!(target instanceof HTMLElement) || event.pointerType === "touch") return;
      const vertical = target.offsetWidth - target.clientWidth >= 10 && target.scrollHeight > target.clientHeight;
      const horizontal = target.offsetHeight - target.clientHeight >= 10 && target.scrollWidth > target.clientWidth;
      if (!vertical && !horizontal) { setHovered(null); return; }
      const rect = target.getBoundingClientRect();
      const overTrack = (vertical && event.clientX >= rect.right - 12) ||
        (horizontal && event.clientY >= rect.bottom - 12);
      setHovered(overTrack ? target : null);
    }
    const clearHover = () => setHovered(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (target instanceof Element && target.closest('textarea,input,select,[contenteditable="true"]')) return;
      if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) {
        markUserScroll(event);
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const rect = target.getBoundingClientRect();
      const onVerticalTrack = target.scrollHeight > target.clientHeight &&
        target.offsetWidth - target.clientWidth > 0 && event.clientX >= rect.right - 14;
      const onHorizontalTrack = target.scrollWidth > target.clientWidth &&
        target.offsetHeight - target.clientHeight > 0 && event.clientY >= rect.bottom - 14;
      if (onVerticalTrack || onHorizontalTrack) userScrollAt.set(target, performance.now());
    };
    doc.addEventListener("scroll", onScroll, true);
    doc.addEventListener("wheel", markUserScroll, { capture: true, passive: true });
    doc.addEventListener("touchmove", markUserScroll, { capture: true, passive: true });
    doc.addEventListener("keydown", onKeyDown, true);
    doc.addEventListener("pointerdown", onPointerDown, true);
    doc.addEventListener("pointermove", onPointerMove, { capture: true, passive: true });
    doc.documentElement.addEventListener("pointerleave", clearHover);
    window.addEventListener("blur", clearHover);
    return () => {
      doc.removeEventListener("scroll", onScroll, true);
      doc.removeEventListener("wheel", markUserScroll, true);
      doc.removeEventListener("touchmove", markUserScroll, true);
      doc.removeEventListener("keydown", onKeyDown, true);
      doc.removeEventListener("pointerdown", onPointerDown, true);
      doc.removeEventListener("pointermove", onPointerMove, true);
      doc.documentElement.removeEventListener("pointerleave", clearHover);
      window.removeEventListener("blur", clearHover);
      hovered?.removeAttribute("data-scrollbar-hover");
      hovered?.removeAttribute("data-scrollbar-active");
      for (const [element, timer] of timers) {
        window.clearTimeout(timer);
        element.removeAttribute("data-scrollbar-active");
      }
      userScrollAt.clear();
      animations.forEach((animation) => animation.cancel());
    };
  }, [shellRef]);
}
