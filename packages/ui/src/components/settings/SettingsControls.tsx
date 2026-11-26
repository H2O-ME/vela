import type { ReactNode } from "react";
import { cn } from "../../lib/cn.js";

/**
 * 设置页共用表单原语。
 *
 * ZCode 用 shadcn 的 Input / Select / Switch；Vela 的 `components/ui` 目前只有
 * Button，因此这里按 ZCode 的尺寸（输入框 h-9、设置行标签 text-ui-base、
 * 开关 32×18）补三个最小原语，避免每个设置分区各写一份 className。
 */
export const settingsInputClass = cn(
  "h-9 w-full min-w-0 rounded-lg border border-[var(--color-input-border)] bg-[var(--color-input)] px-3",
  "text-ui-base text-[var(--color-foreground)] placeholder:text-[var(--color-foreground-subtlest)]",
  "outline-none transition-colors focus:border-[var(--color-input-border-focused)]",
  "disabled:cursor-not-allowed disabled:opacity-60",
);

export const settingsSelectClass = cn(
  settingsInputClass,
  "appearance-none pr-8",
);

export function Field({
  label,
  htmlFor,
  hint,
  children,
}: {
  label: string;
  htmlFor?: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="min-w-0">
      <label
        htmlFor={htmlFor}
        className="mb-1 block text-ui-base text-[var(--color-foreground-subtle)]"
      >
        {label}
      </label>
      {children}
      {hint ? (
        <p className="mt-1 text-ui-xs text-[var(--color-foreground-subtlest)]">{hint}</p>
      ) : null}
    </div>
  );
}

/** 32×18 的开关：拇指 14px，选中态用前景色——与 ZCode Switch 的视觉一致。 */
export function Toggle({
  checked,
  onChange,
  label,
  disabled = false,
}: {
  checked: boolean;
  onChange(checked: boolean): void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-[18px] w-8 shrink-0 items-center rounded-full border transition-colors",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]/40",
        "disabled:cursor-not-allowed disabled:opacity-50",
        checked
          ? "border-transparent bg-[var(--color-foreground)]"
          : "border-[var(--color-border)] bg-[var(--color-surface)]",
      )}
    >
      <span
        className={cn(
          "pointer-events-none block size-3.5 rounded-full transition-transform",
          checked
            ? "translate-x-[15px] bg-[var(--color-background)]"
            : "translate-x-[1px] bg-[var(--color-foreground-subtlest)]",
        )}
      />
    </button>
  );
}

/** Provider 名称首字母占位图标；Vela 没有品牌素材，不伪造第三方 logo。 */
export function ProviderGlyph({ name, className }: { name: string; className?: string }) {
  const letter = name.trim().slice(0, 1).toUpperCase() || "?";
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-4 shrink-0 items-center justify-center rounded bg-[var(--color-surface)]",
        "text-ui-xs font-semibold text-[var(--color-foreground-subtle)]",
        className,
      )}
    >
      {letter}
    </span>
  );
}

/** 128000 → 128K；未知返回 null（调用方不渲染徽标）。 */
export function formatContextWindow(value: number | null): string | null {
  if (value === null || value <= 0) return null;
  if (value >= 1_000_000) {
    const millions = value / 1_000_000;
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`;
  }
  if (value >= 1_000) {
    const thousands = value / 1_000;
    return `${Number.isInteger(thousands) ? thousands : thousands.toFixed(1)}K`;
  }
  return String(value);
}
