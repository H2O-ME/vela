import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { cn } from "../lib/cn.js";
import { t } from "../i18n/messages.js";

/**
 * 用户正文折叠（照 ZCode `ConversationUserInputBody`）。
 *
 * - 阈值 120px（`COLLAPSED_USER_INPUT_CONTENT_MAX_HEIGHT_PX`），溢出容忍 1px；
 * - 未展开时底部渐变 mask（70% 实 → 透明）+ 悬浮圆形展开按钮；
 * - 展开后按钮落到正文下方居中，`max-height` 固定为实测 `scrollHeight`
 *   并以 300ms ease-out 过渡；内容变化重置为收起态（以 rowId+文本为键）。
 *
 * 与 ZCode 的差异（据实裁剪）：Vela 的 `Button`（ui/button）没有 ZCode
 * `variant="outline"`/`size="sm"` 的对应组合，这里用等价的 Tailwind 类
 * 直接写按钮，避免为单个按钮扩设计系统。溢出测量用 RAF 合并同一帧的
 * ResizeObserver 通知，避免长会话多条气泡同帧同步布局（ZCode 同机制）。
 */

export const COLLAPSED_USER_INPUT_CONTENT_MAX_HEIGHT_PX = 120;
const USER_INPUT_CONTENT_OVERFLOW_TOLERANCE_PX = 1;

export function isUserInputContentOverflowing(scrollHeight: number): boolean {
  return (
    scrollHeight >
    COLLAPSED_USER_INPUT_CONTENT_MAX_HEIGHT_PX +
      USER_INPUT_CONTENT_OVERFLOW_TOLERANCE_PX
  );
}

export function resolveUserInputContentMaxHeight(
  expanded: boolean,
  contentScrollHeight: number,
): string {
  const height = expanded
    ? Math.max(contentScrollHeight, COLLAPSED_USER_INPUT_CONTENT_MAX_HEIGHT_PX)
    : COLLAPSED_USER_INPUT_CONTENT_MAX_HEIGHT_PX;
  return `${height}px`;
}

export function UserInputBody({
  children,
  contentText,
  rowId,
}: {
  children: ReactNode;
  contentText: string;
  rowId: string | number;
}) {
  const contentRef = useRef<HTMLDivElement | null>(null);
  const animationFrameRef = useRef<number | null>(null);
  const [contentScrollHeight, setContentScrollHeight] = useState(
    COLLAPSED_USER_INPUT_CONTENT_MAX_HEIGHT_PX,
  );
  const [expandable, setExpandble] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const toggleLabel = t(expanded ? "chat.message.collapse" : "chat.message.expand");

  useEffect(() => {
    setExpanded(false);
  }, [contentText, rowId]);

  useEffect(() => {
    const content = contentRef.current;
    if (!content) {
      setExpandble(false);
      return;
    }

    const updateOverflow = () => {
      const nextScrollHeight = content.scrollHeight;
      setContentScrollHeight((current) =>
        current === nextScrollHeight ? current : nextScrollHeight,
      );
      if (!expanded) {
        const nextExpandable = isUserInputContentOverflowing(nextScrollHeight);
        setExpandble((current) => (current === nextExpandable ? current : nextExpandable));
      }
    };
    const scheduleOverflowUpdate = () => {
      if (animationFrameRef.current !== null) return;

      // 长会话会同时 mount 多条 userInput；逐条同步读取 scrollHeight 会把布局测量
      // 堆进同一提交。用 RAF 合并同一条消息的 ResizeObserver 通知（ZCode 同机制）。
      animationFrameRef.current = -1;
      const frameId = window.requestAnimationFrame(() => {
        animationFrameRef.current = null;
        updateOverflow();
      });
      if (animationFrameRef.current !== null) {
        animationFrameRef.current = frameId;
      }
    };

    scheduleOverflowUpdate();

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(scheduleOverflowUpdate);
      observer.observe(content);
    } else {
      window.addEventListener("resize", scheduleOverflowUpdate);
    }

    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", scheduleOverflowUpdate);
      if (animationFrameRef.current !== null && animationFrameRef.current >= 0) {
        window.cancelAnimationFrame(animationFrameRef.current);
      }
      animationFrameRef.current = null;
    };
  }, [contentText, expanded, rowId]);

  const resolvedMaxHeight = resolveUserInputContentMaxHeight(expanded, contentScrollHeight);

  return (
    <div data-conversation-selectable="true" className="relative min-w-0 flex-1">
      <div
        ref={contentRef}
        data-user-input-collapsible-content="true"
        style={{ maxHeight: resolvedMaxHeight }}
        className={cn(
          "min-w-0 overflow-hidden whitespace-pre-wrap break-words transition-[max-height] duration-300 ease-out motion-reduce:transition-none",
          !expanded && expandable
            ? "[mask-image:linear-gradient(to_bottom,black_0%,black_70%,transparent_100%)] [-webkit-mask-image:linear-gradient(to_bottom,black_0%,black_70%,transparent_100%)]"
            : "",
        )}
      >
        {children}
      </div>
      {expandable ? (
        <div
          className={cn(
            "flex items-center justify-center",
            expanded ? "w-full pt-2" : "absolute inset-x-0 bottom-0 mx-auto",
          )}
        >
          <button
            type="button"
            aria-label={toggleLabel}
            aria-expanded={expanded}
            title={toggleLabel}
            onClick={() => setExpanded((current) => !current)}
            className="flex size-8 items-center justify-center rounded-full border border-[var(--color-border)] bg-[var(--color-background)] text-[var(--color-foreground)] shadow-[0_1px_2px_var(--color-overlay)] backdrop-blur-sm transition-colors hover:bg-[var(--color-surface-hover)]"
          >
            {expanded ? (
              <ChevronUp aria-hidden="true" className="size-4" />
            ) : (
              <ChevronDown aria-hidden="true" className="size-4" />
            )}
          </button>
        </div>
      ) : null}
    </div>
  );
}
