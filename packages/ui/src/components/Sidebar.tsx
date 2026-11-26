import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { cn } from "../lib/cn.js";
import { VelaLogoBadge } from "./VelaLogo.js";

/**
 * 侧边栏容器。
 *
 * 结构照 ZCode `ProjectSidebar`（`packages/ui/src/project-sidebar/index.tsx`）：
 * 264px 固定宽、无背景色、无右侧分割线。ZCode 的 `<aside>` 没有 `bg-sidebar`，
 * 它直接透出窗口根底色（`background-win-alt`）；主会话区的外沿留白也是同一层，
 * 因此会话列表与主区外围天然是一个颜色，靠 frame 的圆角/边框分层，而不是靠色差。
 */
export function Sidebar({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <aside
      className={cn(
        "flex h-full w-[264px] flex-none flex-col overflow-hidden",
        className,
      )}
    >
      {children}
    </aside>
  );
}

/** 顶部拖动区：ZCode `ProjectSidebar` 的 `h-12 shrink-0 [app-region:drag]`，
 * 左侧叠一枚标题栏徽标（ZCode `WindowsTopLeftLogo` 的位置）。帆船是透明底素材，
 * 按裁切后的内容高度 20px 渲染，与 ZCode 的 `size-5` 徽标同高，不加底座。 */
export function SidebarDragRegion() {
  return (
    <div className="relative h-12 flex-none app-drag">
      <span className="pointer-events-none absolute left-3 top-0 flex h-12 items-center">
        <VelaLogoBadge />
      </span>
    </div>
  );
}

/** 列表头：ZCode `ProjectSidebarListHeader`（标题 + 右侧 icon 动作）。 */
export function SidebarListHeader({ title, action }: { title: string; action?: ReactNode }) {
  return (
    <div className="flex min-w-0 shrink-0 items-center gap-1 px-2 pb-2">
      <span className="min-w-0 flex-1 truncate px-2.5 text-ui-base font-medium text-[var(--color-foreground-subtle)]">
        {title}
      </span>
      {action}
    </div>
  );
}

/**
 * 可折叠分区：照 ZCode `WorkspacePurposeSection`。
 *
 * 标题用 `foreground-subtlest`（比列表标题更弱），右侧动作默认透明、
 * 只在 hover / focus / 分区打开时出现——动作是次要入口，不能和标题抢注意力。
 */
export function SidebarSection({
  title,
  action,
  children,
  defaultOpen = true,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <section className="group/section relative min-w-0" aria-label={title}>
      <div className="ml-2 mr-1 flex h-7 min-w-0 items-center">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          className="flex h-7 min-w-0 flex-1 items-center gap-1 px-2.5 text-left text-ui-base font-medium text-[var(--color-foreground-subtlest)] transition-colors hover:text-[var(--color-foreground)] focus-visible:text-[var(--color-foreground)] focus-visible:outline-none"
        >
          <span className="min-w-0 truncate">{title}</span>
          {open ? (
            <ChevronDown
              className="size-3.5 shrink-0 opacity-0 transition-opacity group-hover/section:opacity-100 group-focus-within/section:opacity-100"
              aria-hidden="true"
            />
          ) : (
            <ChevronRight
              className="size-3.5 shrink-0 opacity-0 transition-opacity group-hover/section:opacity-100 group-focus-within/section:opacity-100"
              aria-hidden="true"
            />
          )}
        </button>
        <div className="flex shrink-0 items-center opacity-0 transition-opacity group-hover/section:opacity-100 group-focus-within/section:opacity-100">
          {action}
        </div>
      </div>
      {open ? <div className="flex flex-col gap-0.5 pb-2">{children}</div> : null}
    </section>
  );
}

/**
 * 项目行：照 ZCode `ProjectNodeContent` 的行几何——
 * `ml-2 h-8 rounded-lg pl-2.5 pr-1`，图标 16px，名称用 `text-ui-base`。
 *
 * 选中态用 `bg-selected`：项目行是导航层级，与任务行的 hover 态区分开。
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
        "ml-2 mr-1 flex h-8 min-w-0 items-center gap-2 rounded-lg pl-2.5 pr-1 text-left transition-colors",
        active
          ? "bg-[var(--color-selected)] text-[var(--color-foreground)]"
          : "text-[var(--color-foreground-subtle)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)]",
      )}
    >
      {children}
    </button>
  );
}