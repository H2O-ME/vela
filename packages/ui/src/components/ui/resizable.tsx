import {
  Group,
  Panel,
  Separator,
  useDefaultLayout,
  type GroupProps,
  type Layout,
  type PanelProps,
  type SeparatorProps,
} from "react-resizable-panels";
import { cn } from "../../lib/cn.js";

/**
 * 可拖拽布局面板。
 *
 * 对齐 ZCode `packages/ui/src/components/ui/resizable.tsx` + 工作区面板设计文档：
 * - 工作区 frame 之间留 3~4px 透明热区，指示线是 2px 圆头线，按面板圆角内缩，
 *   hover / 键盘聚焦 / 拖拽时才显示；
 * - 桌面端用 `--color-resize-handle`（sky），不再用边框色铺满整条热区。
 */

/** 通用内部分隔线：1px 细线，两端渐隐。 */
export const RESIZE_HANDLE_CLASS_NAME = cn(
  "group/handle relative z-10 flex shrink-0 items-center justify-center bg-transparent outline-none transition-colors",
  "focus:outline-none focus-visible:outline-none focus-visible:ring-0",
  "hover:bg-[var(--color-border-hover)]/60 data-[separator=hover]:bg-[var(--color-border-hover)]/60 data-[separator=active]:bg-[var(--color-border-hover)]/60 focus-visible:bg-[var(--color-border-hover)]/60",
  "aria-[orientation=vertical]:w-px aria-[orientation=vertical]:h-[calc(100%-32px)] aria-[orientation=vertical]:my-4",
  "aria-[orientation=vertical]:[mask-image:linear-gradient(to_bottom,transparent_0%,black_18%,black_82%,transparent_100%)]",
  "aria-[orientation=vertical]:[-webkit-mask-image:linear-gradient(to_bottom,transparent_0%,black_18%,black_82%,transparent_100%)]",
  "aria-[orientation=horizontal]:h-px aria-[orientation=horizontal]:w-[calc(100%-32px)] aria-[orientation=horizontal]:mx-4",
  "aria-[orientation=horizontal]:[mask-image:linear-gradient(to_right,transparent_0%,black_18%,black_82%,transparent_100%)]",
  "aria-[orientation=horizontal]:[-webkit-mask-image:linear-gradient(to_right,transparent_0%,black_18%,black_82%,transparent_100%)]",
);

/**
 * 工作区独立面板之间的分隔线。
 *
 * 热区透明（4px），指示线只在交互时出现，长度按面板圆角内缩——这是 ZCode
 * 「独立面板」视觉的关键细节：默认看不到任何分隔条，只看到两个圆角面板之间的留白。
 */
export const WORKSPACE_RESIZE_HANDLE_CLASS_NAME = cn(
  "group/handle relative z-10 flex shrink-0 items-center justify-center bg-transparent outline-none",
  "focus:outline-none focus-visible:outline-none focus-visible:ring-0",
  "aria-[orientation=vertical]:w-1 aria-[orientation=vertical]:h-full aria-[orientation=vertical]:cursor-col-resize",
  "aria-[orientation=horizontal]:h-1 aria-[orientation=horizontal]:w-full aria-[orientation=horizontal]:cursor-row-resize",
  "after:pointer-events-none after:absolute after:rounded-full after:bg-[var(--color-resize-handle)] after:opacity-0 after:transition-opacity after:content-['']",
  "hover:after:opacity-100 data-[separator=hover]:after:opacity-100 data-[separator=active]:after:opacity-100 focus-visible:after:opacity-100",
  "aria-[orientation=vertical]:after:inset-y-[var(--workspace-panel-radius)] aria-[orientation=vertical]:after:w-0.5",
  "aria-[orientation=horizontal]:after:inset-x-[var(--workspace-panel-radius)] aria-[orientation=horizontal]:after:h-0.5",
);

/**
 * 布局百分比之和应为 100。组宽极窄时多个 collapsible 面板可能被一起折叠成 0，
 * 一旦持久化，下次挂载会原样恢复且无法自愈——读写时都要丢弃这种布局。
 */
function isUsableLayout(layout: Layout | undefined): layout is Layout {
  if (!layout) return false;
  const sizes = Object.values(layout);
  if (sizes.length === 0 || !sizes.every(Number.isFinite)) return false;
  const total = sizes.reduce((sum, size) => sum + size, 0);
  return total > 99 && total < 101;
}

export function ResizablePanelGroup({
  className,
  layoutId,
  panelIds,
  ...props
}: Omit<GroupProps, "defaultLayout" | "onLayoutChange" | "onLayoutChanged"> & {
  /** 持久化 key。 */
  layoutId: string;
  /** 条件渲染面板时传当前可见面板的 id 列表。 */
  panelIds?: string[];
}) {
  const { defaultLayout, onLayoutChange } = useDefaultLayout({ id: layoutId, panelIds });

  return (
    <Group
      className={cn("flex h-full w-full", className)}
      defaultLayout={isUsableLayout(defaultLayout) ? defaultLayout : undefined}
      onLayoutChange={(layout) => {
        if (isUsableLayout(layout)) onLayoutChange(layout);
      }}
      {...props}
    />
  );
}

export const ResizablePanel = Panel;
export type ResizablePanelProps = PanelProps;

export function ResizableHandle({ className, ...props }: SeparatorProps) {
  return <Separator className={cn(RESIZE_HANDLE_CLASS_NAME, className)} {...props} />;
}

/** 工作区 frame 之间的分隔线（透明热区 + 交互时显示 2px 线）。 */
export function WorkspaceResizeHandle({ className, ...props }: SeparatorProps) {
  return <Separator className={cn(WORKSPACE_RESIZE_HANDLE_CLASS_NAME, className)} {...props} />;
}
