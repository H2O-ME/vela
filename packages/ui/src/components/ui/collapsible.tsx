import { useEffect, useRef, useState } from "react";
import { cn } from "../../lib/cn.js";

/**
 * 高度折叠容器。
 *
 * 对齐 ZCode `components/ui/collapsible.tsx`：300ms、ease-in-out、内容淡入淡出。
 * ZCode 由 Radix 计算 `--radix-collapsible-content-height` 并播放关键帧；
 * Vela 没有引入 Radix，用 `grid-template-rows: 0fr ↔ 1fr` 的关键帧完成同样效果，
 * 不需要测量，也不会在内容流式追加时反复写 inline height。
 *
 * 关键帧而不是 CSS transition：展开时组件刚从 "未挂载" 变成挂载，
 * `setMounted` 与 `setExpanded` 会被 React 批处理进同一次提交，浏览器
 * 没有机会先绘制 0fr 的起始帧，transition 直接跳到终态（实机表现为瞬开）。
 * `data-state` 驱动的 keyframes 不依赖前后两次样式计算，插入 DOM 即播放。
 *
 * 收起后延迟 300ms 卸载：收起动画必须能读到真实内容高度，
 * 提前卸载会让面板在动画首帧就塌成 0，看起来是"啪"地消失。
 */
export function CollapsiblePanel({
  open,
  className,
  contentClassName,
  children,
}: {
  open: boolean;
  className?: string;
  contentClassName?: string;
  children: React.ReactNode;
}) {
  const [mounted, setMounted] = useState(open);
  const [expanded, setExpanded] = useState(open);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    if (open) {
      setMounted(true);
      setExpanded(true);
      return;
    }

    setExpanded(false);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setMounted(false);
    }, 300);
  }, [open]);

  useEffect(
    () => () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    },
    [],
  );

  if (!mounted) return null;

  return (
    <div
      data-state={expanded ? "open" : "closed"}
      className={cn("vela-collapsible grid", className)}
    >
      <div className={cn("min-h-0 overflow-hidden", contentClassName)}>{children}</div>
    </div>
  );
}
