import { useDismissOnApprovalNavigation } from "../../store/StoreProvider.js";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { cn } from "../../lib/cn.js";
import { usePresence } from "../../lib/usePresence.js";

type Position = {
  left?: number;
  right?: number;
  top?: number;
  bottom?: number;
  transform?: string;
};

/**
 * 浮层菜单。
 *
 * ZCode 的菜单全部走 Radix DropdownMenu（Portal + side/align + 100ms 进入动画）。
 * Vela 还没有 Radix，这里用同一个思路的最小实现：
 * - `createPortal` 到 body，锚点位置由触发器的 `getBoundingClientRect()` 计算；
 * - 全屏透明遮罩承接外部点击，Escape 关闭；
 * - 窗口尺寸变化时重新贴靠锚点；
 * - 进入/退出复用 ZCode 同一条动画：`animate-in fade-in-0 zoom-in-95` +
 *   按展开方向选择 `slide-in-from-*`，时长 100ms。
 *
 * `side="top"` 用于 composer 的向上菜单；`side="bottom"` 用于侧栏列表头等
 * 向下展开的菜单。`align="center"` 用于状态胶囊浮层（ZCode PopoverContent
 * align=center 同语义）。默认保持向上，避免改动已有调用点的行为。
 */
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
  const [position, setPosition] = useState<Position | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open) return;

    const update = () => {
      const anchor = anchorRef.current;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      // 12px 视口夹取（照 ZCode 状态胶囊 Popover 的 collisionPadding=12）：
      // 居中对齐时先按锚点中心定位，再按浮层实测宽度把左右缘夹回视口，
      // 否则面板贴近左缘的胶囊会把浮层推出屏幕（translateX(-50%) 后左半截看不到）。
      const panel = panelRef.current;
      const panelWidth = panel?.offsetWidth ?? 0;
      const half = panelWidth / 2;
      const centerLeft = rect.left + rect.width / 2;
      const clampedLeft =
        half > 0
          ? Math.min(
              Math.max(centerLeft, 12 + half),
              Math.max(12 + half, window.innerWidth - 12 - half),
            )
          : centerLeft;
      const horizontal =
        align === "center"
          ? { left: clampedLeft, transform: "translateX(-50%)" }
          : align === "end"
            ? { right: Math.max(12, window.innerWidth - rect.right) }
            : { left: Math.max(12, rect.left) };
      setPosition(
        side === "top"
          ? {
              ...horizontal,
              bottom: Math.max(8, window.innerHeight - rect.top + 4),
            }
          : { ...horizontal, top: Math.max(8, rect.bottom + 4) },
      );
    };

    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [align, anchorRef, open, side]);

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

  if (!mounted || !position) return null;

  return createPortal(
    <>
      <div
        className={cn("fixed inset-0 z-40", exiting && "pointer-events-none")}
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        ref={panelRef}
        role="menu"
        style={position}
        className={cn(
          "fixed z-50 flex flex-col gap-0.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-panel)] p-1 shadow-[var(--shadow-menu)] app-no-drag duration-100",
          exiting && "pointer-events-none",
          side === "top"
            ? cn(
                align === "center"
                  ? "origin-bottom"
                  : align === "end"
                    ? "origin-bottom-right"
                    : "origin-bottom-left",
                exiting
                  ? "animate-out fade-out-0 zoom-out-95 slide-out-to-bottom-1 fill-mode-forwards"
                  : "animate-in fade-in-0 zoom-in-95 slide-in-from-bottom-1",
              )
            : cn(
                align === "end" ? "origin-top-right" : "origin-top-left",
                exiting
                  ? "animate-out fade-out-0 zoom-out-95 slide-out-to-top-1 fill-mode-forwards"
                  : "animate-in fade-in-0 zoom-in-95 slide-in-from-top-1",
              ),
          className,
        )}
      >
        {children}
      </div>
    </>,
    document.body,
  );
}

/** 菜单项：与 ZCode DropdownMenuItem 的行高、hover 底色和 destructive 语义一致。 */
export function MenuItem({
  onSelect,
  disabled = false,
  destructive = false,
  selected = false,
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
      role="menuitem"
      disabled={disabled}
      title={title}
      onClick={onSelect}
      className={cn(
        "flex min-h-7 w-full items-center gap-2 rounded-md px-2 py-1 text-left text-ui-base leading-relaxed transition-colors",
        disabled
          ? "cursor-not-allowed text-[var(--color-foreground-subtlest)]"
          : destructive
            ? "text-[var(--color-danger)] hover:bg-[var(--color-danger)] hover:text-white"
            : "text-[var(--color-foreground)] hover:bg-[var(--color-surface-hover)]",
      )}
    >
      {icon ? (
        <span className="flex size-4 shrink-0 items-center justify-center [&>svg]:size-4">
          {icon}
        </span>
      ) : null}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {selected ? (
        <span
          className="shrink-0 text-[var(--color-foreground)]"
          aria-hidden="true"
        >
          ✓
        </span>
      ) : null}
      {shortcut ? (
        <span className="shrink-0 font-mono text-ui-xs text-[var(--color-foreground-subtlest)]">
          {shortcut}
        </span>
      ) : null}
    </button>
  );
}

/** 菜单分组分隔线：与 ZCode DropdownMenuSeparator 的 1px 弱边框一致。 */
export function MenuSeparator() {
  return (
    <div className="my-0.5 h-px bg-[var(--color-border)]" role="separator" />
  );
}
