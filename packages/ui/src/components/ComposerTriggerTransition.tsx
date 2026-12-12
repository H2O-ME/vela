import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "../lib/cn.js";

/**
 * 工具栏触发器内容切换过渡（照 ZCode `ComposerTriggerTransition` 的宿主化等价实现）。
 *
 * ZCode 用 motion/react 的 AnimatePresence mode="popLayout"：key 在
 * open/closed 间切换时新帧 y 0.75em→0、opacity 0→1，旧帧反向退出，200ms，
 * `[0.4,0,0.2,1]`，reduced-motion 时直接无过渡。
 *
 * Vela 无 motion 依赖（不为单个过渡引入整包），用 CSS 等价实现：
 * - 新内容挂载即播放进入动画（y + opacity，200ms 同缓动）；
 * - 旧内容在 200ms 内绝对定位淡出（popLayout 的等价语义：不占布局、交叉淡化）；
 * - reduced-motion：无动画直接切换（CSS media + JS 双守卫）。
 *
 * 触发点：模型菜单打开/关闭时触发器文案在「选择模型」与当前模型名之间切换
 * （ZCode `showSelectionLabel = composerOptions && open && hasSelectedModel`）。
 */

const TRANSITION_MS = 200;

export function ComposerTriggerTransition({
  open,
  children,
}: {
  open: boolean;
  children: ReactNode;
}) {
  const [rendered, setRendered] = useState<{
    key: boolean;
    node: ReactNode;
    exiting?: { key: boolean; node: ReactNode };
  }>({ key: open, node: children });
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setRendered((current) => {
      if (current.key === open) return { key: open, node: children };
      // 切换：新帧立即进入，旧帧保留 200ms 淡出（由下方 exiting 区渲染）。
      return { key: open, node: children, exiting: current };
    });
  }, [children, open]);

  useEffect(() => {
    if (!rendered.exiting) return;
    exitTimerRef.current = setTimeout(() => {
      setRendered((current) => ({ key: current.key, node: current.node }));
    }, TRANSITION_MS);
    return () => {
      if (exitTimerRef.current) clearTimeout(exitTimerRef.current);
    };
  }, [rendered.exiting]);

  const entering = rendered.exiting ? rendered.exiting : null;

  return (
    <span className="relative flex min-w-0 flex-1 items-center overflow-hidden">
      {entering ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 flex h-[1.3em] items-center gap-1 opacity-0"
          style={{
            transition:
              "transform 200ms cubic-bezier(0.4,0,0.2,1), opacity 200ms cubic-bezier(0.4,0,0.2,1)",
            transform: "translateY(-0.75em)",
          }}
        >
          {entering.node}
        </span>
      ) : null}
      <span
        key={String(rendered.key)}
        data-composer-trigger-frame={rendered.key ? "open" : "closed"}
        className={cn(
          "relative flex h-[1.3em] w-full min-w-0 items-center gap-1",
          rendered.exiting && "composer-trigger-enter",
        )}
      >
        {rendered.node}
      </span>
    </span>
  );
}
