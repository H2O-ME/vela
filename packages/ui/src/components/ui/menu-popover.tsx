import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Check } from "lucide-react";
import { cn } from "../../lib/cn.js";
import { usePresence } from "../../lib/usePresence.js";
import { useOverlayFocus } from "../../lib/useOverlayFocus.js";
import { useDismissOnApprovalNavigation } from "../../store/StoreProvider.js";
import { handleMenuKey } from "./menu-keyboard.js";

/** 首帧测量实际菜单，空间不足时翻面。键盘滚动菜单内部不移动锚点。 */
export function MenuPopover({
  open,
  onClose,
  anchorRef,
  align = "start",
  side = "top",
  className,
  children,
}: {
  open: boolean;
  onClose(): void;
  anchorRef: RefObject<HTMLElement | null>;
  align?: "start" | "center" | "end";
  side?: "top" | "bottom";
  className?: string;
  children: ReactNode;
}) {
  const { mounted, exiting } = usePresence(open, 100);
  useDismissOnApprovalNavigation(open, onClose);
  const panelRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    const anchor = anchorRef.current;
    if (!open || !panel || !anchor) return;
    const update = () => {
      const rect = anchor.getBoundingClientRect();
      const width = panel.offsetWidth;
      const x = align === "end" ? rect.right - width
        : align === "center" ? rect.left + (rect.width - width) / 2 : rect.left;
      const above = rect.top - 16;
      const below = window.innerHeight - rect.bottom - 16;
      const height = panel.scrollHeight + 2;
      const top = side === "top" ? height <= above || above >= below : height > below && above > below;
      panel.style.left = `${Math.max(12, Math.min(x, window.innerWidth - width - 12))}px`;
      panel.style.top = top ? "auto" : `${rect.bottom + 4}px`;
      panel.style.bottom = top ? `${window.innerHeight - rect.top + 4}px` : "auto";
      panel.style.setProperty("--menu-available-height", `${Math.max(0, top ? above : below)}px`);
      panel.style.transformOrigin = `${Math.max(0, Math.min(width, rect.left + rect.width / 2 - panel.offsetLeft))}px ${top ? "bottom" : "top"}`;
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(anchor);
    observer.observe(panel);
    const followScroll = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(anchor)) update();
    };
    window.addEventListener("resize", update);
    window.addEventListener("scroll", followScroll, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", followScroll, true);
    };
  }, [align, anchorRef, open, side]);
  useOverlayFocus(panelRef, open);

  if (!mounted) return null;
  return createPortal(
    <>
      <div
        className={cn("fixed inset-0 z-[94]", exiting && "pointer-events-none")}
        onMouseDown={(event) => {
          // 遮罩只负责吞掉菜单外落点并阻止编辑器失焦；关闭统一交给 click，
          // 避免同一击在 mousedown 关闭、click 又被触发按钮打开的时序竞态。
          event.preventDefault();
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) onClose();
        }}
        aria-hidden="true"
      />
      <div
        ref={panelRef}
        role="menu"
        tabIndex={-1}
        inert={exiting}
        onMouseDown={(event) => event.preventDefault()}
        onKeyDown={(event) => handleMenuKey(event, onClose)}
        className={cn(
          "fixed z-[95] flex max-h-[var(--menu-available-height)] max-w-[calc(100vw-1.5rem)] flex-col gap-0.5 overflow-y-auto overscroll-contain rounded-lg border border-border bg-menu p-1 shadow-[var(--shadow-menu)] outline-none app-no-drag duration-100",
          exiting ? "pointer-events-none animate-out fade-out-0 zoom-out-95 fill-mode-forwards" : "animate-in fade-in-0 zoom-in-95",
          className,
        )}
      >
        {children}
      </div>
    </>,
    document.body,
  );
}

export function MenuItem({
  onSelect,
  disabled = false,
  destructive = false,
  selected,
  title,
  icon,
  shortcut,
  children,
}: {
  onSelect(): void;
  disabled?: boolean;
  destructive?: boolean;
  selected?: boolean;
  title?: string;
  icon?: ReactNode;
  shortcut?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role={selected === undefined ? "menuitem" : "menuitemradio"}
      aria-checked={selected}
      disabled={disabled}
      title={title}
      onClick={onSelect}
      className={cn(
        "flex min-h-8 w-full items-center gap-2 rounded-md px-2 py-1 text-left text-ui-base leading-relaxed transition-colors duration-100",
        disabled ? "cursor-not-allowed text-foreground-subtlest opacity-70"
          : destructive ? "text-destructive hover:bg-danger-surface focus-visible:bg-danger-surface"
          : selected ? "bg-selected font-medium text-selected-foreground"
          : "text-foreground hover:bg-menu-hover",
      )}
    >
      {icon && <span className="flex size-4 shrink-0 items-center justify-center [&>svg]:size-4">{icon}</span>}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {selected && <Check className="size-4 shrink-0 text-foreground" aria-hidden="true" />}
      {shortcut && <kbd className="shrink-0 font-sans text-ui-sm text-foreground-subtle">{shortcut}</kbd>}
    </button>
  );
}

export function MenuSeparator() {
  return <div className="my-1 h-px shrink-0 bg-border" role="separator" />;
}
