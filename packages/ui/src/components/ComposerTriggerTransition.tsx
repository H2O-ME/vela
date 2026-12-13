import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "../lib/cn.js";

/**
 * 工具栏触发器内容切换过渡（照 ZCode `ComposerTriggerTransition` 的宿主化等价实现）。
 *
 * ZCode 用 motion/react 的 AnimatePresence mode="popLayout"：key 在
 * open/closed 间切换时新帧 y 0.75em→0、opacity 0→1 上滑进入，旧帧反向
 * y→-0.75em、opacity→0 退出，200ms，`[0.4,0,0.2,1]`，reduced-motion 跳过。
 *
 * Vela 无 motion 依赖（不为单个过渡引入整包），用 CSS 等价实现：
 * - 切换帧存进 state（渲染期派生，不在 effect 里回写，避免 children 新引用
 *   驱动无限更新）；
 * - 新帧挂载即播放 `.composer-trigger-enter` 进入动画；
 * - 旧帧绝对定位、反向播退出动画，200ms 后由定时器拆掉（popLayout 语义）；
 * - reduced-motion：不保留旧帧，CSS media + 上方守卫双保险。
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
  const [frame, setFrame] = useState<{
    key: boolean;
    node: ReactNode;
    exiting?: { key: boolean; node: ReactNode };
  }>({ key: open, node: children });
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 切换帧：只在 open 边沿推进（children 文案本身随 open 变化，本帧 node
  // 直接用本次渲染的 children）。不在 effect 里 setState——effect 依赖
  // [children] 时每次父渲染都是新引用，会与无条件 setRendered 组成循环。
  if (frame.key !== open) {
    setFrame({
      key: open,
      node: children,
      exiting: { key: frame.key, node: frame.node },
    });
  }

  const exiting = frame.exiting ?? null;

  useEffect(() => {
    if (!exiting) return;
    exitTimerRef.current = setTimeout(() => {
      exitTimerRef.current = null;
      setFrame((current) =>
        current.exiting ? { key: current.key, node: current.node } : current,
      );
    }, TRANSITION_MS);
    return () => {
      if (exitTimerRef.current) clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    };
  }, [exiting]);

  return (
    <span className="relative flex min-w-0 flex-1 items-center overflow-hidden">
      {exiting ? (
        <span
          aria-hidden="true"
          className="composer-trigger-exit pointer-events-none absolute inset-0 flex h-[1.3em] items-center gap-1"
        >
          {exiting.node}
        </span>
      ) : null}
      <span
        key={String(frame.key)}
        data-composer-trigger-frame={frame.key ? "open" : "closed"}
        className={cn(
          "relative flex h-[1.3em] w-full min-w-0 items-center gap-1",
          exiting && "composer-trigger-enter",
        )}
      >
        {exiting ? children : frame.node}
      </span>
    </span>
  );
}
