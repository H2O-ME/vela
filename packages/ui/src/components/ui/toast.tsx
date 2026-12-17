import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { CircleCheck, Info, TriangleAlert, X } from "lucide-react";
import { cn } from "../../lib/cn.js";

/**
 * 轻量 toast 提示（照 ZCode `components/ui/toast.tsx` 的契约裁剪）。
 *
 * 不引入第三方库，用 React portal 渲染到 body：
 * - 默认 3 秒自动消失，退出动画 200ms；
 * - `durationMs <= 0` 常驻（进度型提示用 `updateToast` 切终态重启计时）；
 * - 非队列化：多条同时展示，按位置分栈；
 * - `dedupeKey` 让同一业务的新结果替换旧结果并移到栈底
 *   （附件超限连选多次只显示一条最新警告）。
 */

export type ToastPosition =
  | "top-center"
  | "top-right"
  | "bottom-left"
  | "bottom-center";
export type ToastVariant = "info" | "warning" | "success";

export interface ToastOptions {
  durationMs?: number;
  position?: ToastPosition;
  variant?: ToastVariant;
  /** 同一业务目标与动作的稳定键；新结果替换旧结果并移到栈底。 */
  dedupeKey?: string;
  dismissible?: boolean;
  dismissLabel?: string;
}

export interface ToastItem {
  id: number;
  message: string;
  durationMs: number;
  position: ToastPosition;
  variant: ToastVariant;
  dedupeKey?: string;
  dismissible: boolean;
  dismissLabel?: string;
}

export type ToastUpdate = Partial<Omit<ToastItem, "id">>;

/** 同键替换并移到栈底（照 ZCode `upsertToastItem`）。 */
export function upsertToastItem(
  items: readonly ToastItem[],
  item: ToastItem,
): ToastItem[] {
  if (!item.dedupeKey) return [...items, item];
  return [...items.filter((current) => current.dedupeKey !== item.dedupeKey), item];
}

export function resolveToastStackClassName(position: ToastPosition): string {
  const bottomInset = "bottom-[calc(1rem+env(safe-area-inset-bottom))]";
  switch (position) {
    case "top-center":
      return "fixed top-16 left-1/2 z-[9999] flex -translate-x-1/2 flex-col items-center gap-2";
    case "top-right":
      return "fixed right-4 top-16 z-[9999] flex max-w-[calc(100vw-2rem)] flex-col items-end gap-2";
    case "bottom-left":
      return `fixed ${bottomInset} left-4 z-[9999] flex flex-col items-start gap-2`;
    case "bottom-center":
      return `fixed ${bottomInset} left-1/2 z-[9999] flex -translate-x-1/2 flex-col items-center gap-2`;
  }
}

let nextId = 0;
let addToast: ((item: ToastItem) => void) | null = null;
let removeToast: ((id: number) => void) | null = null;
let updateToastItem: ((id: number, patch: ToastUpdate) => void) | null = null;
const pendingToastIds = new Set<number>();
const pendingToastUpdates = new Map<number, ToastUpdate>();
const dismissedBeforeMountToastIds = new Set<number>();
const DEFAULT_TOAST_DURATION_MS = 3000;
const TOAST_TRANSITION_DURATION_MS = 200;

function ensureHost(): void {
  if (addToast || typeof document === "undefined") return;
  const host = document.createElement("div");
  host.id = "vela-toast-host";
  document.body.appendChild(host);
  const root = createRoot(host);
  root.render(<ToastContainer />);
}

function ToastContainer() {
  const [items, setItems] = useState<ToastItem[]>([]);

  useEffect(() => {
    addToast = (item: ToastItem) => {
      pendingToastIds.delete(item.id);
      const pendingUpdate = pendingToastUpdates.get(item.id);
      pendingToastUpdates.delete(item.id);
      if (dismissedBeforeMountToastIds.has(item.id)) {
        dismissedBeforeMountToastIds.delete(item.id);
        return;
      }
      setItems((prev) =>
        upsertToastItem(
          prev,
          pendingUpdate ? { ...item, ...pendingUpdate } : item,
        ),
      );
    };
    removeToast = (id: number) => {
      setItems((prev) => prev.filter((item) => item.id !== id));
    };
    updateToastItem = (id: number, patch: ToastUpdate) => {
      setItems((prev) =>
        prev.map((item) => (item.id === id ? { ...item, ...patch } : item)),
      );
    };

    return () => {
      addToast = null;
      removeToast = null;
      updateToastItem = null;
    };
  }, []);

  const handleRemove = (id: number) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
  };

  const topCenterItems = items.filter((item) => item.position === "top-center");
  const topRightItems = items.filter((item) => item.position === "top-right");
  const bottomLeftItems = items.filter((item) => item.position === "bottom-left");
  const bottomCenterItems = items.filter(
    (item) => item.position === "bottom-center",
  );

  return (
    <>
      <div className={resolveToastStackClassName("top-center")}>
        {topCenterItems.map((item) => (
          <ToastMessage key={item.id} item={item} onDone={handleRemove} />
        ))}
      </div>
      <div className={resolveToastStackClassName("top-right")}>
        {topRightItems.map((item) => (
          <ToastMessage key={item.id} item={item} onDone={handleRemove} />
        ))}
      </div>
      <div className={resolveToastStackClassName("bottom-left")}>
        {bottomLeftItems.map((item) => (
          <ToastMessage key={item.id} item={item} onDone={handleRemove} isBottom />
        ))}
      </div>
      <div className={resolveToastStackClassName("bottom-center")}>
        {bottomCenterItems.map((item) => (
          <ToastMessage key={item.id} item={item} onDone={handleRemove} isBottom />
        ))}
      </div>
    </>
  );
}

function ToastMessage({
  item,
  onDone,
  isBottom,
}: {
  item: ToastItem;
  onDone: (id: number) => void;
  isBottom?: boolean;
}) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    requestAnimationFrame(() => setVisible(true));

    if (!Number.isFinite(item.durationMs) || item.durationMs <= 0) {
      return undefined;
    }

    const timer = setTimeout(() => {
      setVisible(false);
      setTimeout(() => onDone(item.id), TOAST_TRANSITION_DURATION_MS);
    }, item.durationMs);

    return () => clearTimeout(timer);
    // 持续中的 Toast 使用 duration=0；切换到终态时更新 duration，重新启动自动消失计时器。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.durationMs]);

  const dismissWithTransition = () => {
    setVisible(false);
    window.setTimeout(() => onDone(item.id), TOAST_TRANSITION_DURATION_MS);
  };

  return (
    <ToastMessageView
      item={item}
      visible={visible}
      isBottom={isBottom}
      onDismiss={dismissWithTransition}
    />
  );
}

function ToastMessageView({
  item,
  visible,
  isBottom,
  onDismiss,
}: {
  item: ToastItem;
  visible: boolean;
  isBottom?: boolean;
  onDismiss?: () => void;
}) {
  const [title, ...bodyLines] = item.message.split("\n");
  const body = bodyLines.join("\n").trim();
  const isTopRight = item.position === "top-right";

  return (
    <div
      role="status"
      className={cn(
        "w-fit max-w-[min(26rem,calc(100vw-2rem))] rounded-xl border border-border bg-popover text-ui-base text-foreground shadow-[var(--shadow-menu)] transition-[translate,scale,opacity] duration-200 ease-out motion-reduce:translate-none motion-reduce:scale-none motion-reduce:transition-opacity",
        // 右上角从右侧进入（ZCode 同语义：顶部居中的纵向缩放无法表达右滑）。
        isTopRight
          ? visible
            ? "translate-x-0 opacity-100"
            : "translate-x-[calc(100%+1rem)] opacity-0"
          : isBottom
            ? visible
              ? "translate-y-0 scale-100 opacity-100"
              : "translate-y-1 scale-[0.98] opacity-0"
            : visible
              ? "translate-y-0 scale-100 opacity-100"
              : "-translate-y-1 scale-[0.98] opacity-0",
      )}
    >
      <div className="flex min-w-0 items-center gap-4 px-4">
        {item.variant === "warning" ? (
          <TriangleAlert
            className="size-4 shrink-0 text-warning"
            aria-hidden="true"
          />
        ) : item.variant === "success" ? (
          <CircleCheck
            className="size-4 shrink-0 text-[var(--color-success)]"
            aria-hidden="true"
          />
        ) : (
          <Info
            className="size-4 shrink-0 text-foreground-subtle"
            aria-hidden="true"
          />
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-1 py-3 text-ui-base [overflow-wrap:anywhere]">
          <div className="font-medium leading-snug">{title}</div>
          {body ? (
            <div className="whitespace-pre-line text-ui-caption leading-relaxed text-foreground-subtle">
              {body}
            </div>
          ) : null}
        </div>
        {item.dismissible ? (
          <button
            type="button"
            onClick={onDismiss}
            aria-label={item.dismissLabel ?? "Close"}
            className="flex size-6 shrink-0 items-center justify-center rounded-md text-foreground-subtle hover:bg-hover hover:text-foreground"
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** 弹出一条 toast，自动消失（`durationMs <= 0` 常驻）。返回 id 供 `updateToast` 收尾。 */
export function toast(message: string, options?: ToastOptions): number {
  nextId += 1;
  const id = nextId;
  const durationMs = options?.durationMs ?? DEFAULT_TOAST_DURATION_MS;
  const item: ToastItem = {
    id,
    message,
    durationMs,
    position: options?.position ?? "top-center",
    variant: options?.variant ?? "info",
    dedupeKey: options?.dedupeKey,
    dismissible: options?.dismissible ?? true,
    dismissLabel: options?.dismissLabel,
  };
  ensureHost();
  if (addToast) {
    addToast(item);
  } else {
    pendingToastIds.add(id);
  }
  return id;
}

/** 更新一条已弹出的 toast（如进度型切终态、重启自动消失计时）。 */
export function updateToast(id: number, patch: ToastUpdate): void {
  if (updateToastItem) {
    updateToastItem(id, patch);
    return;
  }
  const pending = pendingToastUpdates.get(id) ?? {};
  pendingToastUpdates.set(id, { ...pending, ...patch });
}

/** 主动关闭一条 toast（挂载前调用则标记为已关闭，挂载后不再显示）。 */
export function dismissToast(id: number): void {
  if (removeToast) {
    removeToast(id);
    return;
  }
  dismissedBeforeMountToastIds.add(id);
  pendingToastIds.delete(id);
  pendingToastUpdates.delete(id);
}
