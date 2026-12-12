import { useEffect, useRef, type RefObject } from "react";
import type { PanelImperativeHandle } from "react-resizable-panels";

/**
 * 面板开关宽度过渡（照 ZCode `useAnimatedResizablePanel` 的宿主化子集）。
 *
 * ZCode 的机制：开关时给 panel 元素临时加 `transition-[flex-grow]
 * duration-200 ease-out`，下一帧再 collapse/expand，布局提交后读真实
 * CSSTransition 完成即拆掉临时样式。窗口 resize 与拖拽不触发（只在
 * open 变化时启用），reduced-motion 时不加过渡。
 *
 * Vela 只需终端/侧栏两个面板的开关过渡；sidebar 自身是 CSS 宽度过渡
 * （Workbench 的 transition-[width]），不进本 hook。
 */

const WIDTH_TRANSITION_CLASSES = [
  "transition-[flex-grow]",
  "duration-200",
  "ease-out",
  "motion-reduce:transition-none",
] as const;

function prepareWidthTransition(element: HTMLElement): {
  dispose(): void;
  settle(): void;
} {
  let active = true;
  let frame = 0;
  element.classList.add(...WIDTH_TRANSITION_CLASSES);
  const dispose = () => {
    if (!active) return;
    active = false;
    window.cancelAnimationFrame(frame);
    element.classList.remove(...WIDTH_TRANSITION_CLASSES);
  };
  return {
    dispose,
    settle() {
      // 等 Panel 的目标布局提交后读真实过渡；完成/取消/零变化都能清理。
      frame = window.requestAnimationFrame(() => {
        if (!active) return;
        const animations = element
          .getAnimations()
          .filter(
            (animation) =>
              animation instanceof CSSTransition &&
              animation.transitionProperty === "flex-grow",
          );
        if (animations.length === 0) {
          dispose();
          return;
        }
        let finished = 0;
        for (const animation of animations) {
          animation.onfinish = () => {
            finished += 1;
            if (finished >= animations.length) dispose();
          };
          animation.oncancel = () => dispose();
        }
      });
    },
  };
}

/**
 * 把 open 变化接到 panel.expand/collapse 并附带宽度过渡。
 *
 * - 首次挂载不动画（避免初始布局动画闪一下）；
 * - reduced-motion 时直接开关；
 * - 延后一帧执行尺寸命令（Panel 约束先注册，避免 constraints-not-found）。
 */
export function useAnimatedPanel(
  panelRef: RefObject<PanelImperativeHandle | null>,
  open: boolean,
): RefObject<HTMLDivElement | null> {
  const elementRef = useRef<HTMLDivElement>(null);
  const hasHandledRef = useRef(false);

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    if (!hasHandledRef.current) {
      hasHandledRef.current = true;
      return;
    }
    const element = elementRef.current;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const transition =
      element && !reduced ? prepareWidthTransition(element) : undefined;
    const rafId = window.requestAnimationFrame(() => {
      if (open) panel.expand();
      else panel.collapse();
      transition?.settle();
    });
    return () => {
      window.cancelAnimationFrame(rafId);
      transition?.dispose();
    };
  }, [panelRef, open]);

  return elementRef;
}
