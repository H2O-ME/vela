import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ComponentProps,
  type Ref,
} from "react";
import { cn } from "../../lib/cn.js";

type ScrollMaskState = "none" | "top" | "bottom" | "both";

/**
 * 滚动列表的上下边缘渐隐。
 *
 * 逐字对齐 ZCode `components/ui/scroll-fade-viewport.tsx`：
 * - mask 只在真的还有可滚内容时出现（`maxScrollTop <= 1` 判定为 none），
 *   否则短列表会凭空少掉首尾像素；
 * - 渐隐高度 24px，顶部/底部/两端各自一套渐变；
 * - 滚动用 passive 监听（不阻塞滚轮），尺寸变化走 ResizeObserver + rAF 合并，
 *   因为侧栏宽度拖拽会连续触发 resize。
 *
 * `ref` 透出的是**滚动节点本身**，调用方原本挂在滚动容器上的逻辑
 * （吸底、恢复位置）可以继续用同一个节点。
 */
const SCROLL_MASK_CLASS_BY_STATE: Record<ScrollMaskState, string> = {
  none: "",
  top: "[mask-image:linear-gradient(to_bottom,transparent_0,black_24px,black_100%)] [-webkit-mask-image:linear-gradient(to_bottom,transparent_0,black_24px,black_100%)]",
  // Tailwind 任意值里用下划线代表 calc 里的空格。
  bottom:
    "[mask-image:linear-gradient(to_bottom,black_0,black_calc(100%_-_24px),transparent_100%)] [-webkit-mask-image:linear-gradient(to_bottom,black_0,black_calc(100%_-_24px),transparent_100%)]",
  both: "[mask-image:linear-gradient(to_bottom,transparent_0,black_24px,black_calc(100%_-_24px),transparent_100%)] [-webkit-mask-image:linear-gradient(to_bottom,transparent_0,black_24px,black_calc(100%_-_24px),transparent_100%)]",
};

export function ScrollFadeViewport({
  className,
  children,
  ref,
  ...props
}: ComponentProps<"div"> & { ref?: Ref<HTMLDivElement> }) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [maskState, setMaskState] = useState<ScrollMaskState>("none");

  // 与 ZCode 一致：调用方拿到的是滚动节点本身（挂载后才非空）。
  useImperativeHandle(ref, () => viewportRef.current as HTMLDivElement, []);

  useEffect(() => {
    const viewport = viewportRef.current;
    const content = contentRef.current;
    if (!viewport || !content) {
      setMaskState("none");
      return;
    }

    const updateMaskState = () => {
      const maxScrollTop = viewport.scrollHeight - viewport.clientHeight;
      if (maxScrollTop <= 1) {
        setMaskState("none");
        return;
      }
      const hasHiddenTop = viewport.scrollTop > 1;
      const hasHiddenBottom = viewport.scrollTop < maxScrollTop - 1;
      setMaskState(
        hasHiddenTop && hasHiddenBottom
          ? "both"
          : hasHiddenTop
            ? "top"
            : hasHiddenBottom
              ? "bottom"
              : "none",
      );
    };

    let rafId: number | null = null;
    const scheduleUpdate = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        updateMaskState();
      });
    };

    updateMaskState();
    viewport.addEventListener("scroll", updateMaskState, { passive: true });

    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", scheduleUpdate);
      return () => {
        viewport.removeEventListener("scroll", updateMaskState);
        window.removeEventListener("resize", scheduleUpdate);
        if (rafId !== null) cancelAnimationFrame(rafId);
      };
    }

    const resizeObserver = new ResizeObserver(scheduleUpdate);
    resizeObserver.observe(viewport);
    resizeObserver.observe(content);
    window.addEventListener("resize", scheduleUpdate);

    return () => {
      viewport.removeEventListener("scroll", updateMaskState);
      resizeObserver.disconnect();
      window.removeEventListener("resize", scheduleUpdate);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, []);

  return (
    <div
      ref={viewportRef}
      data-scroll-mask={maskState}
      className={cn(
        // 滚动条覆盖式渲染，不预留轨道宽度，避免列表右侧多出一条空带。
        "min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:auto]",
        SCROLL_MASK_CLASS_BY_STATE[maskState],
        className,
      )}
      {...props}
    >
      <div ref={contentRef}>{children}</div>
    </div>
  );
}
