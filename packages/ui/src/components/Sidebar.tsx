import type { ReactNode } from "react";
import { cn } from "../lib/cn.js";

/**
 * 侧边栏容器。
 *
 * 宽度固定 264px（与 ZCode 的侧边栏默认值一致）：这个宽度能容纳
 * "图标 + 两级缩进的项目名 + 时间戳"，再窄就会频繁截断，
 * 再宽则在 1280px 窗口下挤压主内容区。
 */
export function Sidebar({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <aside
      className={cn(
        "flex h-full w-[264px] flex-none flex-col overflow-hidden border-r border-[var(--color-border)] bg-[var(--color-sidebar)]",
        className,
      )}
    >
      {children}
    </aside>
  );
}

/** 侧边栏顶部拖动区：无边框窗口需要一块可抓取的区域来移动窗口。 */
export function SidebarDragRegion() {
  return <div className="h-9 flex-none app-drag" aria-hidden="true" />;
}

export function SidebarSection({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex min-h-0 flex-col">
      <header className="flex h-7 flex-none items-center justify-between px-2.5">
        <span className="text-ui-xs font-medium uppercase tracking-wide text-[var(--color-foreground-faint)]">
          {title}
        </span>
        {action}
      </header>
      <div className="flex flex-col gap-0.5 px-1.5 pb-2">{children}</div>
    </section>
  );
}

/**
 * 列表行。
 *
 * 选中态用浅色背景而不是强调色描边：侧边栏同时可能有"选中"与"运行中"
 * 两种状态，用同一种视觉语言会让用户分不清哪个是当前会话。
 */
export function SidebarRow({
  active,
  onClick,
  children,
  title,
}: {
  active?: boolean;
  onClick?(): void;
  children: ReactNode;
  title?: string;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className={cn(
        "group flex h-7 w-full items-center gap-2 rounded-md px-2 text-left transition-colors",
        active
          ? "bg-[var(--color-surface-active)] text-[var(--color-foreground)]"
          : "text-[var(--color-foreground-muted)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)]",
      )}
    >
      {children}
    </button>
  );
}
