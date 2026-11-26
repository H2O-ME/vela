import { useEffect, useLayoutEffect, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { cn } from "../../lib/cn.js";

/**
 * 向上展开的浮层菜单。
 *
 * ZCode 的 composer 菜单用 Radix DropdownMenu（Portal + `side="top"`）：
 * 因为输入壳有 `overflow-hidden`，菜单必须渲染到 body 才能越出卡片边界。
 * Vela 还没有 Radix，这里用同一个思路的最小实现：
 * - `createPortal` 到 body，锚点位置由触发器的 `getBoundingClientRect()` 计算；
 * - 全屏透明遮罩承接外部点击，Escape 关闭；
 * - 窗口尺寸变化时重新贴靠锚点。
 */
export function MenuPopover({
  open,
  onClose,
  anchorRef,
  align = "start",
  className,
  children,
}: {
  open: boolean;
  onClose(): void;
  anchorRef: RefObject<HTMLElement | null>;
  align?: "start" | "end";
  className?: string;
  children: ReactNode;
}) {
  const [position, setPosition] = useState<{
    left?: number;
    right?: number;
    bottom: number;
  } | null>(null);

  useLayoutEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }

    const update = () => {
      const anchor = anchorRef.current;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      // 8px 视口夹取：菜单贴近窗口边缘时也不能被裁掉。
      setPosition(
        align === "end"
          ? { right: Math.max(8, window.innerWidth - rect.right), bottom: Math.max(8, window.innerHeight - rect.top + 4) }
          : { left: Math.max(8, rect.left), bottom: Math.max(8, window.innerHeight - rect.top + 4) },
      );
    };

    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [align, anchorRef, open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, open]);

  if (!open || !position) return null;

  return createPortal(
    <>
      <div className="fixed inset-0 z-40" onClick={onClose} aria-hidden="true" />
      <div
        role="menu"
        style={{ left: position.left, right: position.right, bottom: position.bottom }}
        className={cn(
          "fixed z-50 flex flex-col gap-0.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-panel)] p-1 shadow-[var(--shadow-menu)] app-no-drag",
          className,
        )}
      >
        {children}
      </div>
    </>,
    document.body,
  );
}