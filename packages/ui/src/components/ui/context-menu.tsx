import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useDismissOnApprovalNavigation } from "../../store/StoreProvider.js";
import { createPortal } from "react-dom";
import { cn } from "../../lib/cn.js";
import { usePresence } from "../../lib/usePresence.js";
import { useOverlayFocus } from "../../lib/useOverlayFocus.js";
import { handleMenuKey } from "./menu-keyboard.js";

export interface ContextMenuPoint {
  x: number;
  y: number;
}

/**
 * 右键菜单。
 *
 * ZCode 用 Radix ContextMenu：在指针位置展开 100ms 的 fade/zoom 动画，
 * 超出视口时自动翻转。Vela 没有 Radix，这里按同一行为实现：
 * - 首次挂载后测量实际尺寸，把菜单夹进视口（右下角右键不会跑出屏幕）；
 * - Escape / 点击空白 / 滚动关闭；
 * - 进入与退出复用 tw-animate-css，时长与 ZCode 的菜单一致。
 */
export function ContextMenu({
  open,
  point,
  onClose,
  children,
  className,
}: {
  open: boolean;
  point: ContextMenuPoint | null;
  onClose(): void;
  children: ReactNode;
  className?: string;
}) {
  const { mounted, exiting } = usePresence(open, 100);
  useDismissOnApprovalNavigation(open, onClose);
  const menuRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<ContextMenuPoint | null>(null);

  useLayoutEffect(() => {
    const element = menuRef.current;
    if (!open || !point || !element) return;
    const update = () => setPosition({
      x: Math.max(8, Math.min(point.x, window.innerWidth - element.offsetWidth - 8)),
      y: Math.max(8, Math.min(point.y, window.innerHeight - element.offsetHeight - 8)),
    });
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [open, point]);
  useOverlayFocus(menuRef, open && !!point);

  useEffect(() => {
    if (!open) return;
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
      onClose();
    };
    window.addEventListener("scroll", onScroll, true);
    return () => window.removeEventListener("scroll", onScroll, true);
  }, [onClose, open]);

  const location = position ?? point;
  if (!mounted || !location) return null;

  return createPortal(
    <>
      <div
        className={cn("fixed inset-0 z-[70]", exiting && "pointer-events-none")}
        onClick={onClose}
        onContextMenu={(event) => {
          event.preventDefault();
          onClose();
        }}
        aria-hidden="true"
      />
      <div
        ref={menuRef}
        role="menu"
        inert={exiting}
        tabIndex={-1}
        onKeyDown={(event) => handleMenuKey(event, onClose)}
        style={{ left: location.x, top: location.y }}
        className={cn(
          "fixed z-[71] flex max-h-[min(70vh,420px)] w-52 flex-col gap-0.5 overflow-y-auto rounded-lg border border-border bg-menu p-1 shadow-[var(--shadow-menu)] app-no-drag duration-100",
          exiting && "pointer-events-none",
          exiting
            ? "animate-out fade-out-0 zoom-out-95 fill-mode-forwards"
            : "origin-top-left animate-in fade-in-0 zoom-in-95",
          className,
        )}
      >
        {children}
      </div>
    </>,
    document.body,
  );
}
