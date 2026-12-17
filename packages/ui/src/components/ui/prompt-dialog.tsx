import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "../../lib/cn.js";
import { usePresence } from "../../lib/usePresence.js";
import { useOverlayFocus } from "../../lib/useOverlayFocus.js";
import { t } from "../../i18n/messages.js";
import { Button } from "./button.js";
import { useDismissOnApprovalNavigation } from "../../store/StoreProvider.js";

/**
 * 轻量对话框原语。
 *
 * ZCode 的确认框 / 重命名框都走 Radix AlertDialog / Dialog：遮罩 100ms 淡入，
 * 面板 100ms fade + zoom，关闭时先播退出动画再卸载。Vela 没有 Radix，
 * 这里用同一套 tw-animate-css 类复刻，行为上保持一致：
 * Escape / 点遮罩取消、Enter 提交、打开时自动聚焦。
 */

/**
 * 对话框外壳（Radix Dialog 的仓内替代）。
 *
 * 导出给需要同款遮罩/动画协议的自定义对话框复用（如错误详情浮层）：
 * 面板宽度与内容完全由调用方决定，Escape / 点遮罩关闭行为保持一致。
 */
export function DialogShell({
  open,
  onCancel,
  children,
  labelledBy,
  className,
}: {
  open: boolean;
  onCancel(): void;
  children: ReactNode;
  labelledBy: string;
  className?: string;
}) {
  const { mounted, exiting } = usePresence(open, 100);
  useDismissOnApprovalNavigation(open, onCancel);

  const panelRef = useRef<HTMLDivElement>(null);
  useOverlayFocus(panelRef, open);

  if (!mounted) return null;

  return createPortal(
    <div
      className={cn(
        "fixed inset-0 z-[90] flex items-center justify-center bg-[var(--color-overlay)] p-4 duration-100",
        exiting
          ? "pointer-events-none animate-out fade-out-0 fill-mode-forwards"
          : "animate-in fade-in-0",
      )}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        tabIndex={-1}
        inert={exiting}
        aria-modal="true"
        aria-labelledby={labelledBy}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) onCancel();
        }}
        className={cn(
          "max-h-[calc(100dvh-2rem)] w-full max-w-sm overflow-y-auto overscroll-contain rounded-2xl border border-border bg-popover p-5 shadow-[var(--shadow-menu)] outline-none duration-100",
          exiting && "pointer-events-none",
          exiting
            ? "animate-out fade-out-0 zoom-out-95 fill-mode-forwards"
            : "animate-in fade-in-0 zoom-in-95",
          className,
        )}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

export function ConfirmDialog({
  open,
  titleId,
  title,
  description,
  confirmLabel,
  destructive = false,
  busy = false,
  confirmDisabled = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  titleId: string;
  title: string;
  description?: string;
  confirmLabel?: string;
  destructive?: boolean;
  busy?: boolean;
  /** 确认前置条件未满足（如预检被阻塞）时禁用确认键；busy 与它互相独立。 */
  confirmDisabled?: boolean;
  onConfirm(): void;
  onCancel(): void;
}) {
  return (
    <DialogShell open={open} onCancel={() => { if (!busy) onCancel(); }} labelledBy={titleId}>
      <h2
        id={titleId}
        className="text-ui-base font-semibold text-[var(--color-foreground)]"
      >
        {title}
      </h2>
      {description ? (
        <p className="mt-2 text-ui-base leading-relaxed whitespace-pre-line [overflow-wrap:anywhere] text-foreground-subtle">
          {description}
        </p>
      ) : null}
      <div className="mt-4 flex justify-end gap-2">
        <Button
          variant="secondary"
          size="sm"
          onClick={onCancel}
          disabled={busy}
        >
          {t("common.cancel")}
        </Button>
        <Button
          variant={destructive ? "danger" : "primary"}
          size="sm"
          onClick={onConfirm}
          disabled={busy || confirmDisabled}
        >
          {confirmLabel ?? t("common.confirm")}
        </Button>
      </div>
    </DialogShell>
  );
}

export function PromptDialog({
  open,
  titleId,
  title,
  description,
  label,
  initialValue = "",
  placeholder,
  confirmLabel,
  busy = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  titleId: string;
  title: string;
  description?: string;
  label: string;
  initialValue?: string;
  placeholder?: string;
  confirmLabel?: string;
  busy?: boolean;
  onConfirm(value: string): void;
  onCancel(): void;
}) {
  const [value, setValue] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setValue(initialValue);
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [initialValue, open]);

  const submit = (): void => {
    const next = value.trim();
    if (next.length === 0 || busy) return;
    onConfirm(next);
  };

  return (
    <DialogShell open={open} onCancel={() => { if (!busy) onCancel(); }} labelledBy={titleId}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <h2
          id={titleId}
          className="text-ui-base font-semibold text-[var(--color-foreground)]"
        >
          {title}
        </h2>
        {description ? (
          <p className="mt-2 text-ui-sm leading-relaxed text-[var(--color-foreground-subtle)]">
            {description}
          </p>
        ) : null}
        <input
          ref={inputRef}
          value={value}
          aria-label={label}
          placeholder={placeholder}
          onChange={(event) => setValue(event.target.value)}
          className="mt-4 h-9 w-full rounded-lg border border-input-border bg-input px-3 text-ui-base text-foreground outline-none placeholder:text-foreground-subtlest focus:border-input-border-focused focus:ring-2 focus:ring-ring/15"
        />
        <div className="mt-4 flex justify-end gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={onCancel}
            disabled={busy}
          >
            {t("common.cancel")}
          </Button>
          <Button
            type="submit"
            variant="primary"
            size="sm"
            disabled={busy || value.trim().length === 0}
          >
            {confirmLabel ?? t("common.save")}
          </Button>
        </div>
      </form>
    </DialogShell>
  );
}
