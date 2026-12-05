import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useDismissOnApprovalNavigation } from "../../store/StoreProvider.js";
import { createPortal } from "react-dom";
import { cn } from "../../lib/cn.js";
import { usePresence } from "../../lib/usePresence.js";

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
    if (!open || !point) return;
    setPosition(point);
  }, [open, point]);

  useLayoutEffect(() => {
    if (!open) return;
    const element = menuRef.current;
    if (!element || !position) return;
    const rect = element.getBoundingClientRect();
    const margin = 8;
    const nextX = Math.min(position.x, window.innerWidth - rect.width - margin);
    const nextY = Math.min(position.y, window.innerHeight - rect.height - margin);
    if (nextX !== position.x || nextY !== position.y) {
      setPosition({ x: Math.max(margin, nextX), y: Math.max(margin, nextY) });
    }
  }, [open, position]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    // 捕获阶段关闭：右键菜单打开时滚动列表，菜单不应继续悬空。
    const onScroll = () => onClose();
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [onClose, open]);

  if (!mounted || !position) return null;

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
        style={{ left: position.x, top: position.y }}
        className={cn(
          "fixed z-[71] flex max-h-[min(70vh,420px)] w-52 flex-col gap-0.5 overflow-y-auto rounded-lg border border-[var(--color-border)] bg-[var(--color-panel)] p-1 shadow-[var(--shadow-menu)] app-no-drag duration-100",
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
