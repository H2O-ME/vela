import type { ReactNode } from "react";
import { Search, X } from "lucide-react";
import { cn } from "../../lib/cn.js";

/**
 * 设置页共用表单原语。
 *
 * ZCode 用 shadcn 的 Input / Select / Switch；Vela 的 `components/ui` 目前只有
 * Button，因此这里按 ZCode 的尺寸（输入框 h-9、设置行标签 text-ui-base、
 * 开关 32×18）补三个最小原语，避免每个设置分区各写一份 className。
 */
export const settingsInputClass = cn(
  "h-9 w-full min-w-0 rounded-lg border border-input-border bg-input px-3",
  "text-ui-base text-foreground placeholder:text-foreground-subtlest",
  "outline-none transition-[border-color,box-shadow] duration-150 enabled:hover:border-input-border-hover focus:border-input-border-focused! focus:ring-2 focus:ring-ring/15",
  "disabled:cursor-not-allowed disabled:opacity-60",
);

export const settingsSelectClass = cn(
  settingsInputClass,
  "appearance-none pr-8",
);

/**
 * 设置卡片与设置行。
 *
 * 结构照 ZCode `settings/SettingsPageParts.tsx` 的 `SettingsGroupCard` /
 * `SettingsRow`：卡片只负责圆角、边框与裁切，行之间用上边框分隔；
 * 每行是「标签 + 说明」左列、「控件」右列（192px），需要整行输入时
 * 通过 `detail` 放到下方。常规与外观分区共用这一套，避免各写一份
 * 间距和字号。
 */
export function SettingsGroupCard({ children }: { children: ReactNode }) {
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card">
      {children}
    </div>
  );
}

/** ZCode `SettingsResourceGroupHeader`：分组标题 + 数量 + 右侧动作。 */
export function SettingsResourceGroupHeader({
  title,
  count,
  actions,
}: {
  title: string;
  count: number;
  actions?: ReactNode;
}) {
  const heading = (
    <h3 className="flex h-7 items-center gap-1.5 text-ui-base font-medium text-foreground">
      {title}
      <span className="text-ui-sm font-normal text-foreground-subtle">{count}</span>
    </h3>
  );
  return actions ? (
    <div className="flex flex-wrap items-center justify-between gap-3">
      {heading}
      {actions}
    </div>
  ) : heading;
}

/** ZCode `SettingsResourceList`：圆角 surface 容器，行间 0.5 边框分隔。 */
export function SettingsResourceList<T>({
  items,
  getKey,
  renderItem,
}: {
  items: readonly T[];
  getKey: (item: T) => string;
  renderItem: (item: T) => ReactNode;
}) {
  if (items.length === 0) return null;
  return (
    <div className="overflow-hidden rounded-xl bg-surface">
      {items.map((item, index) => (
        <div key={getKey(item)}>
          {index > 0 ? <div className="h-px bg-border/50" aria-hidden="true" /> : null}
          {renderItem(item)}
        </div>
      ))}
    </div>
  );
}

/** ZCode `SettingsSearchInput` 同款：圆角搜索框 + 显式清除按钮。 */
export function SettingsSearchInput({
  value,
  onChange,
  placeholder,
  ariaLabel,
  clearLabel,
  className,
}: {
  value: string;
  onChange(value: string): void;
  placeholder: string;
  ariaLabel: string;
  clearLabel: string;
  className?: string;
}) {
  return (
    <div className={cn("relative min-w-0", className)}>
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-foreground-subtle"
        strokeWidth={1.8}
      />
      <input
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label={ariaLabel}
        className={cn(settingsInputClass, "h-9 rounded-xl pl-9 pr-9 [&::-webkit-search-cancel-button]:appearance-none")}
      />
      {value ? (
        <button
          type="button"
          aria-label={clearLabel}
          onClick={() => onChange("")}
          className="absolute right-2 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded-full text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground"
        >
          <X className="size-3.5" strokeWidth={1.8} />
        </button>
      ) : null}
    </div>
  );
}

export function SettingsRow({
  label,
  description,
  control,
  detail,
  controlLayout = "default",
  settingId,
  searchHighlighted = false,
}: {
  label: string;
  description?: string;
  control: ReactNode;
  detail?: ReactNode;
  /** wide 给 260px 级下拉框留位置；默认列宽对齐 ZCode 的 192px。 */
  controlLayout?: "default" | "wide";
  /**
   * 设置项稳定 id（搜索定位用，照 ZCode `searchTarget` 行 id）：
   * 搜索选中后宿主按此 id 滚动到行并闪一次高亮。
   */
  settingId?: string;
  /** 本行正被搜索定位高亮（宿主从 searchTarget 派生）。 */
  searchHighlighted?: boolean;
}) {
  return (
    <div
      data-settings-row={settingId}
      tabIndex={settingId ? -1 : undefined}
      className={cn(
        "border-t border-border px-4 py-3 first:border-t-0",
        searchHighlighted && "bg-accent ring-1 ring-inset ring-input-border-focused",
      )}
    >
      <div
        className={cn(
          "grid items-center gap-4",
          controlLayout === "wide"
            ? "grid-cols-1 sm:grid-cols-[minmax(0,1fr)_280px]"
            : "grid-cols-[minmax(0,1fr)_192px]",
        )}
      >
        <div className="min-w-0">
          <div className="text-ui-base font-medium text-foreground">{label}</div>
          {description ? (
            <div className="mt-1 text-ui-base leading-6 text-foreground-subtle [overflow-wrap:anywhere]">
              {description}
            </div>
          ) : null}
        </div>
        <div className="flex w-full min-w-0 flex-nowrap items-center justify-end gap-2">
          {controlLayout === "wide" ? detail : null}
          {control}
        </div>
      </div>
      {detail && controlLayout !== "wide" ? <div className="mt-3">{detail}</div> : null}
    </div>
  );
}

export function Field({
  label,
  htmlFor,
  hint,
  error,
  settingId,
  searchHighlighted = false,
  children,
}: {
  label: string;
  htmlFor?: string;
  hint?: string;
  /** 字段级校验错误（照 ZCode `SubagentsSection.validate()` 就地展示）。 */
  error?: string;
  /** 搜索定位目标 id（与 SettingsRow 同一机制，模型表单字段用）。 */
  settingId?: string;
  searchHighlighted?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      data-settings-row={settingId}
      tabIndex={settingId ? -1 : undefined}
      className={cn("min-w-0 rounded-md", searchHighlighted && "task-search-result-highlight")}
    >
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
      {error ? (
        <p className="mt-1 text-ui-xs text-[var(--color-destructive)]">{error}</p>
      ) : null}
    </div>
  );
}

/** 32×18 的开关，选中时采用主操作的底色和前景色。 */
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
        "relative inline-flex h-[18px] w-8 shrink-0 items-center rounded-full border transition-colors duration-150 before:absolute before:-inset-y-1 before:inset-x-0",
        "border-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40",
        "disabled:cursor-not-allowed disabled:opacity-50",
        checked ? "bg-primary" : "bg-primary/30",
      )}
    >
      <span
        className={cn(
          "pointer-events-none block size-4 rounded-full bg-primary-foreground transition-transform duration-150 ease-out",
          checked ? "translate-x-3.5" : "translate-x-0",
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
