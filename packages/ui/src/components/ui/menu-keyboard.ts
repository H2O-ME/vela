import type { KeyboardEvent } from "react";

/** 菜单内移动真实焦点。输入框仍独占左右方向、Home、End 及输入法选词。 */
export function handleMenuKey(event: KeyboardEvent<HTMLElement>, close: () => void): void {
  if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
  const root = event.currentTarget;
  const target = event.target as HTMLElement;
  if (!root.contains(target)) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) close();
    return;
  }
  if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
  const input = target instanceof HTMLInputElement;
  if (target.matches('textarea,select,[contenteditable="true"]')) return;
  const first = event.key === "Home" && !input;
  const last = event.key === "End" && !input;
  const submit = input && event.key === "Enter";
  const direction = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
  if (!first && !last && !direction && !submit) return;
  const items = Array.from(root.querySelectorAll<HTMLElement>(
    '[role^="menuitem"]:not(:disabled):not([aria-disabled="true"])',
  )).filter((item) => {
    if (item.closest('[inert], [aria-hidden="true"]')) return false;
    for (let node: HTMLElement | null = item; node && node !== document.body; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") {
        return false;
      }
    }
    return true;
  });
  if (!items.length) return;
  event.preventDefault();
  if (submit) {
    if (!event.repeat) items[0]!.click();
    return;
  }
  const index = items.indexOf(target);
  if (index === 0 && direction < 0) {
    const search = root.querySelector<HTMLInputElement>("input[data-autofocus]");
    if (search) { search.focus(); return; }
  }
  const next = first ? 0 : last ? items.length - 1 : index < 0
    ? direction > 0 ? 0 : items.length - 1
    : (index + direction + items.length) % items.length;
  items[next]?.focus();
}
