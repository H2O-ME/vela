import { useLayoutEffect, useRef, type ReactNode } from "react";
import { cn } from "../../lib/cn.js";
import { usePresence } from "../../lib/usePresence.js";

interface PanelProps {
  open: boolean;
  className?: string;
  contentClassName?: string;
  stableLayout?: boolean;
  children: ReactNode;
}

/** 折叠高度/透明度动画时长（打开 190ms 收起 140ms，照 styles.css 的过渡曲线）。 */
const CLOSE_ANIMATION_MS = 140;

/**
 * 折叠面板。
 *
 * 历史上 `stableLayout` 分支为了避免逐帧重测量虚拟行高度，在打开瞬间整块
 * 挂载、收起瞬间整块卸载，结果摘要行（已查阅/已执行）与思考行展开收起
 * 完全没有动画——用户点开的一帧内容直接跳出来。现在两条路径合一：打开
 * 时由 @starting-style 从 0fr 起播生长，收起时保留挂载 140ms 播放收起后
 * 才卸载。动画期间虚拟行高度逐帧变化由 ConversationTimeline 的
 * ResizeObserver 持续吸收（既有机制），不会错位。
 *
 * `entering` 只标记「由收起切到展开」的那一帧，@starting-style 据此从
 * 0fr 起播；虚拟历史重挂已展开面板时 wasOpen 为 true，不重播（measured
 * 保持实高，与 ZCode Radix Collapsible 的 mounted-open 语义一致）。
 */
export function CollapsiblePanel({ stableLayout, ...props }: PanelProps) {
  const { open, className, contentClassName, children } = props;
  const { mounted, exiting } = usePresence(open, CLOSE_ANIMATION_MS);
  const wasOpen = useRef(open);
  useLayoutEffect(() => { wasOpen.current = open; }, [open]);
  const entering = open && !wasOpen.current;
  if (!mounted) return null;
  return (
    <div
      data-animate-open={entering ? "" : undefined}
      data-state={open ? "open" : "closed"}
      data-stable-layout={stableLayout ? "" : undefined}
      inert={exiting}
      className={cn("vela-collapsible grid", className)}
    >
      <div className="min-h-0 overflow-hidden">
        <div className={contentClassName}>{children}</div>
      </div>
    </div>
  );
}
