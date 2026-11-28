import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { cn } from "../lib/cn.js";
import { t } from "../i18n/messages.js";
import { VelaLogoMark } from "./VelaLogo.js";

/**
 * 草稿态空态问候：时间问候语 + 自适应字号。
 *
 * 移植自 ZCode `v4/ConversationDraftEmptyState.tsx`：
 * - 问候语按 5/9/12/14/18/23 点自动换档，跨过边界时定时刷新；
 * - 字号在 20~30px 之间按容器自身可用宽度适配（不是视口宽度），
 *   避免侧栏收窄时标题折行把输入框顶下去再弹回。
 *
 * 偏离：ZCode 水印使用 `Z.svg` 资产与暗色渐变图；Vela 使用用户提供的
 * 帆船 logo，去色后作为低透明度水印（见 `VelaLogoMark`）。
 */

const GREETING_BOUNDARY_HOURS = [5, 9, 12, 14, 18, 23] as const;
const GREETING_MIN_FONT_SIZE_PX = 20;
const GREETING_MAX_FONT_SIZE_PX = 30;

/** ZCode `chat.empty.greeting.*`（zh-CN）逐条对齐。 */
type GreetingMessageId =
  | "chat.empty.greeting.morningEarly"
  | "chat.empty.greeting.morning"
  | "chat.empty.greeting.noon"
  | "chat.empty.greeting.afternoon"
  | "chat.empty.greeting.evening"
  | "chat.empty.greeting.lateNight";

export function getChatEmptyGreetingMessageId(date: Date = new Date()): GreetingMessageId {
  const hour = date.getHours();

  if (hour >= 5 && hour < 9) return "chat.empty.greeting.morningEarly";
  if (hour >= 9 && hour < 12) return "chat.empty.greeting.morning";
  if (hour >= 12 && hour < 14) return "chat.empty.greeting.noon";
  if (hour >= 14 && hour < 18) return "chat.empty.greeting.afternoon";
  if (hour >= 18 && hour < 23) return "chat.empty.greeting.evening";

  return "chat.empty.greeting.lateNight";
}

export function getNextChatEmptyGreetingDelayMs(date: Date = new Date()): number {
  const candidates = GREETING_BOUNDARY_HOURS.map((hour) => {
    const boundary = new Date(date);
    boundary.setHours(hour, 0, 0, 0);
    return boundary;
  });
  const tomorrowFirstBoundary = new Date(date);
  tomorrowFirstBoundary.setDate(tomorrowFirstBoundary.getDate() + 1);
  tomorrowFirstBoundary.setHours(GREETING_BOUNDARY_HOURS[0], 0, 0, 0);

  const nextBoundary =
    candidates.find((candidate) => candidate.getTime() > date.getTime()) ?? tomorrowFirstBoundary;

  return Math.max(1, nextBoundary.getTime() - date.getTime());
}

export function resolveGreetingFontSizePx({
  availableWidthPx,
  naturalTextWidthPx,
}: {
  availableWidthPx: number;
  naturalTextWidthPx: number;
}): number {
  if (
    !Number.isFinite(availableWidthPx) ||
    !Number.isFinite(naturalTextWidthPx) ||
    availableWidthPx <= 0 ||
    naturalTextWidthPx <= 0 ||
    availableWidthPx >= naturalTextWidthPx
  ) {
    return GREETING_MAX_FONT_SIZE_PX;
  }

  return Math.max(
    GREETING_MIN_FONT_SIZE_PX,
    Math.min(
      GREETING_MAX_FONT_SIZE_PX,
      Math.floor(GREETING_MAX_FONT_SIZE_PX * (availableWidthPx / naturalTextWidthPx)),
    ),
  );
}

export function DraftGreeting({ className }: { className?: string }) {
  const [greetingDate, setGreetingDate] = useState(() => new Date());
  const greetingContainerRef = useRef<HTMLParagraphElement | null>(null);
  const greetingMeasurementRef = useRef<HTMLSpanElement | null>(null);
  const greeting = t(getChatEmptyGreetingMessageId(greetingDate));

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      setGreetingDate(new Date());
    }, getNextChatEmptyGreetingDelayMs(greetingDate));

    return () => {
      window.clearTimeout(timeout);
    };
  }, [greetingDate]);

  useLayoutEffect(() => {
    const container = greetingContainerRef.current;
    const measurement = greetingMeasurementRef.current;
    if (!container || !measurement) {
      return;
    }

    const measure = () => {
      const containerStyle = window.getComputedStyle(container);
      const horizontalPaddingPx =
        Number.parseFloat(containerStyle.paddingLeft) +
        Number.parseFloat(containerStyle.paddingRight);
      const availableWidthPx = Math.max(
        0,
        container.getBoundingClientRect().width - horizontalPaddingPx,
      );
      const naturalTextWidthPx = measurement.getBoundingClientRect().width;
      const nextFontSizePx = resolveGreetingFontSizePx({
        availableWidthPx,
        naturalTextWidthPx,
      });

      const nextFontSize = `${nextFontSizePx}px`;
      if (container.style.getPropertyValue("--vela-draft-greeting-font-size") === nextFontSize) {
        return;
      }
      // 字号只属于 DOM 投影，必须在本次绘制前直接适配，
      // 否则 RO → RAF → React state 会先画出旧字号的两行标题再弹回。
      container.style.setProperty("--vela-draft-greeting-font-size", nextFontSize);
    };

    measure();

    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => {
        window.removeEventListener("resize", measure);
      };
    }

    // 分别观察可见标题容器和固定字号的隐藏测量区，只在两者真实相撞时缩小，
    // 避免观察随字号变化的高度形成 RO 循环。
    const observer = new ResizeObserver(measure);
    observer.observe(measurement.parentElement!);
    observer.observe(measurement);
    return () => {
      observer.disconnect();
    };
  }, [greeting]);

  return (
    <div
      className={cn(
        "relative mb-10 flex w-full flex-col items-center justify-center gap-6 sm:mb-8 animate-in fade-in-0 slide-in-from-bottom-2 duration-200 motion-reduce:animate-none",
        className,
      )}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute left-1/2 top-1/2 w-[min(72vw,25rem)] -mt-10 -translate-x-1/2 -translate-y-1/2"
      >
        <VelaLogoMark
          variant="watermark"
          className={cn(
            // 素材已裁到内容边界，宽度即内容宽度，高度按固有比例自适应。
            "h-auto w-full",
            "[-webkit-mask-image:linear-gradient(to_bottom,black_0%,transparent_70%,transparent_100%)]",
            "[-webkit-mask-repeat:no-repeat] [-webkit-mask-size:100%_100%]",
            "[mask-image:linear-gradient(to_bottom,black_0%,transparent_70%,transparent_100%)]",
            "[mask-repeat:no-repeat] [mask-size:100%_100%]",
          )}
        />
      </div>
      <p
        ref={greetingContainerRef}
        data-vela-draft-greeting="true"
        className="relative z-10 w-full px-4 text-center font-medium text-[length:var(--vela-draft-greeting-font-size,30px)]/[1.2] text-[var(--color-foreground)]"
      >
        <span
          aria-hidden="true"
          className="pointer-events-none invisible absolute inset-x-4 whitespace-nowrap text-3xl/[1.2]"
        >
          <span ref={greetingMeasurementRef} className="inline-block">
            {greeting}
          </span>
        </span>
        <span>{greeting}</span>
      </p>
    </div>
  );
}
