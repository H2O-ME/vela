import {
  createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type Dispatch, type ReactNode, type SetStateAction,
} from "react";
import { cn } from "../lib/cn.js";
import { useDismissOnApprovalNavigation } from "../store/StoreProvider.js";
import { Button } from "./ui/button.js";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.js";

type CapsuleId = "goal" | "todo" | "git" | "activity";
const StatusCapsuleContext = createContext<{
  open: CapsuleId | null;
  setOpen: Dispatch<SetStateAction<CapsuleId | null>>;
  hiddenLabels: string[];
} | null>(null);

/** 与 ZCode v4/ConversationStatusPanel 一样，只按完整文案宽度判断折叠和恢复。 */
export function ComposerStatusRow({ children }: { children: ReactNode }) {
  const row = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<CapsuleId | null>(null);
  const [hiddenLabels, setHiddenLabels] = useState<string[]>([]);
  const dismiss = useCallback(() => setOpen(null), []);
  useDismissOnApprovalNavigation(open !== null, dismiss);
  useLayoutEffect(() => {
    const element = row.current;
    if (!element) return;
    const observed = new WeakSet<Element>();
    let frame = 0;
    const measure = () => {
      const buttons = Array.from(element.querySelectorAll<HTMLElement>("[data-status-capsule]"));
      const sizes = buttons.map((button) => {
        const css = getComputedStyle(button);
        const label = button.querySelector("[data-capsule-label]");
        const range = document.createRange();
        if (label) range.selectNodeContents(label.firstElementChild ?? label);
        const secondary = button.querySelector("[data-status-capsule-secondary]");
        const full = (button.firstElementChild?.getBoundingClientRect().width ?? 0) +
          (label ? range.getBoundingClientRect().width : 0) + (secondary?.getBoundingClientRect().width ?? 0) +
          parseFloat(css.paddingLeft) + parseFloat(css.paddingRight) + parseFloat(css.borderLeftWidth) +
          parseFloat(css.borderRightWidth) + parseFloat(css.columnGap) * (secondary ? 2 : 1);
        return { id: button.dataset.statusCapsule!, full, max: parseFloat(css.maxWidth) };
      });
      const total = sizes.reduce((sum, item) => sum + Math.min(item.full, item.max), 0) +
        Math.max(0, buttons.length - 1) * parseFloat(getComputedStyle(element).columnGap);
      const narrow = total > element.clientWidth + 0.5;
      const next = sizes.filter(({ id, full, max }) => id !== "goal" && (narrow || full > max + 0.5)).map(({ id }) => id);
      setHiddenLabels((previous) => previous.join() === next.join() ? previous : next);
      buttons.forEach((button) => {
        if (observed.has(button)) return;
        observed.add(button);
        resize.observe(button);
      });
    };
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };
    const resize = new ResizeObserver(schedule);
    resize.observe(element);
    const mutation = new MutationObserver(schedule);
    mutation.observe(element, { childList: true, subtree: true, characterData: true });
    measure();
    return () => {
      if (frame) cancelAnimationFrame(frame);
      mutation.disconnect();
      resize.disconnect();
    };
  }, []);
  const value = useMemo(() => ({ open, setOpen, hiddenLabels }), [open, hiddenLabels]);
  return (
    <StatusCapsuleContext.Provider value={value}>
      <div className="@container min-w-0 max-w-full px-3">
        <div ref={row} data-composer-status-row="" className="flex min-w-0 max-w-full items-center justify-center gap-2 pb-4 empty:hidden @max-[640px]:gap-1">
          {children}
        </div>
      </div>
    </StatusCapsuleContext.Provider>
  );
}

export function StatusCapsuleTitle({ title }: { title: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [overflow, setOverflow] = useState(false);
  // 照 ZCode v4/ConversationStatusPanel：溢出淡出在首帧绘制后再测，不阻塞开屏提交。
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => setOverflow(node.scrollWidth > node.clientWidth);
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    measure();
    return () => observer.disconnect();
  }, [title]);
  return (
    <span ref={ref} className={cn("block min-w-0 overflow-hidden whitespace-nowrap",
      overflow && "[mask-image:linear-gradient(to_right,black_calc(100%_-_1rem),transparent)]")}>
      {title}
    </span>
  );
}

type Content = (close: () => void) => ReactNode;

// 把列表创建留给 Portal 挂载期，关闭动画期间仍保留原来的内容和尺寸。
function CapsuleBody({ render, close }: { render: Content; close(): void }) {
  return render(close);
}

export function StatusCapsule({ id, label, icon, secondary, title, children, dataAttributes }: {
  id: CapsuleId;
  label: string;
  icon: ReactNode;
  secondary?: ReactNode;
  title?: string;
  children: Content;
  dataAttributes?: Record<`data-${string}`, string | number | undefined>;
}) {
  const { open, setOpen, hiddenLabels } = useContext(StatusCapsuleContext)!;
  const close = useCallback(() => setOpen((current) => current === id ? null : current), [id, setOpen]);
  useEffect(() => close, [close]);
  const hideLabel = hiddenLabels.includes(id);
  return (
    <Popover open={open === id} onOpenChange={(next) => next ? setOpen(id) : close()}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" data-status-capsule={id} {...dataAttributes}
          aria-label={hideLabel ? label : undefined} title={title ?? label}
          className={cn(
            "relative grid h-8 min-w-min max-w-64 shrink gap-1.5 rounded-full border-[0.5px] border-input-border bg-input bg-clip-border pl-2 pr-2.5 text-ui-base font-normal shadow-(--shadow-composer-soft) backdrop-blur-md @max-[640px]:gap-1",
            hideLabel ? "shrink-0 grid-cols-[auto_auto]" : secondary != null ? "grid-cols-[auto_minmax(0,1fr)_auto]" : "grid-cols-[auto_minmax(0,1fr)]",
          )}>
          <span className={cn("flex h-4 shrink-0 items-center justify-center", id === "activity" ? "min-w-4" : "w-4")} aria-hidden>{icon}</span>
          <span data-capsule-label="" className={cn("min-w-0 text-ui-base", hideLabel ? "pointer-events-none invisible absolute w-max whitespace-nowrap" : "overflow-hidden")}>
            <StatusCapsuleTitle title={label} />
          </span>
          {secondary != null && <span data-status-capsule-secondary="" className="flex shrink-0 items-center gap-1 text-ui-sm text-foreground-subtle tabular-nums">{secondary}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent side="top" align="center" collisionPadding={12} aria-label={label} data-status-capsule-content={id}
        className={cn("composer-status-popover max-h-[min(60dvh,var(--radix-popover-content-available-height))] w-80 max-w-[calc(100vw-1.5rem)] overflow-y-auto overscroll-contain rounded-xl p-2",
          (id === "git" || id === "activity") && "gap-0")}>
        <CapsuleBody render={children} close={close} />
      </PopoverContent>
    </Popover>
  );
}
