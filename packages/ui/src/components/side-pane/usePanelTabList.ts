import { useLayoutEffect, useRef, type KeyboardEvent } from "react";

/** 两个横向标签栏都只移动焦点。Enter / Space 由原生按钮激活，避免经过终端时切换会话。 */
export function usePanelTabList(activeId: string | undefined) {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const list = ref.current;
    if (!list) return;
    const reveal = () => {
      const selected = list.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      selected?.scrollIntoView({ block: "nearest", inline: "nearest" });
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    return () => observer.disconnect();
  }, [activeId]);

  useLayoutEffect(() => {
    const list = ref.current;
    if (!list) return;
    const scroll = (event: WheelEvent) => {
      if (event.ctrlKey || event.shiftKey || event.deltaX || !event.deltaY) return;
      if (list.scrollWidth <= list.clientWidth) return;
      event.preventDefault();
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? list.clientWidth : 1;
      list.scrollLeft += event.deltaY * unit;
    };
    list.addEventListener("wheel", scroll, { passive: false });
    return () => list.removeEventListener("wheel", scroll);
  }, []);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return;
    const target = event.target;
    if (!(target instanceof HTMLElement) || target.getAttribute("role") !== "tab") return;
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]'));
    const index = items.indexOf(target);
    if (index < 0) return;
    let next: number;
    switch (event.key) {
      case "ArrowLeft": next = (index + items.length - 1) % items.length; break;
      case "ArrowRight": next = (index + 1) % items.length; break;
      case "Home": next = 0; break;
      case "End": next = items.length - 1; break;
      default: return;
    }
    event.preventDefault();
    items[next]?.focus();
  }

  return { ref, onKeyDown };
}
