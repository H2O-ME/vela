import { useLayoutEffect, type RefObject } from "react";

const focusable = 'button, a[href], input, textarea, select, [tabindex], [contenteditable="true"]';

function isVisuallyFocusable(item: HTMLElement): boolean {
  // checkVisibility 在旧版 Chromium/Electron 中不可用；不可达性本身无需
  // 依赖该 API：隐藏项通常 display:none 或被 inert/aria-hidden 包裹，
  // 保留这些确定的 DOM 条件即可，也避免浮层打开时因可选 API 抛错。
  if (item.closest('[inert], [aria-hidden="true"]')) return false;
  for (let node: HTMLElement | null = item; node && node !== document.body; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") {
      return false;
    }
  }
  return true;
}

function tabStops(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(focusable)).filter(
    (item) => item.tabIndex >= 0 && !item.matches(":disabled") && isVisuallyFocusable(item),
  );
}

/** 面板拥有焦点的时间只覆盖打开态。退出动画期间即把键盘交还触发位置。 */
export function useOverlayFocus(ref: RefObject<HTMLElement | null>, open: boolean): void {
  useLayoutEffect(() => {
    const panel = ref.current;
    if (!open || !panel) return;
    const previous = document.activeElement;
    if (!panel.contains(previous)) {
      const items = tabStops(panel);
      const initial = items.find((item) => item.hasAttribute("data-autofocus")) ??
        items.find((item) => item.matches('[aria-checked="true"], [aria-current="page"]')) ??
        items[0] ?? panel;
      initial.focus({ preventScroll: true });
      if (initial !== panel) initial.scrollIntoView({ block: "nearest", inline: "nearest" });
    }

    function cycle(event: KeyboardEvent) {
      if (event.key !== "Tab" || event.defaultPrevented || event.isComposing) return;
      const root = event.currentTarget as HTMLElement;
      const items = tabStops(root);
      const first = items[0];
      const last = items.at(-1);
      const active = document.activeElement;
      if (!first || active === root || active === (event.shiftKey ? first : last)) {
        event.preventDefault();
        ((event.shiftKey ? last : first) ?? root).focus();
      }
    }
    panel.addEventListener("keydown", cycle);
    return () => {
      panel.removeEventListener("keydown", cycle);
      // 转到另一个弹窗或新的编辑目标后，旧面板不得抢回焦点。
      const active = document.activeElement;
      if (active !== document.body && !panel.contains(active)) return;
      if (previous instanceof HTMLElement && previous.isConnected && !previous.closest("[inert]")) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [open, ref]);
}
