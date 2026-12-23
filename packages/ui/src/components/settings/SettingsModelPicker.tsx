import { useMemo, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import type { ProviderView } from "@vela/shared";
import { cn } from "../../lib/cn.js";
import { t } from "../../i18n/messages.js";
import { MenuItem, MenuPopover, MenuSeparator } from "../ui/menu-popover.js";
import { modelOptionGroups } from "./subagentsSettingsShared.js";

/**
 * 设置页模型选择器（照 ZCode `ModelConfigSelect` 的触发器和分组列表）。
 *
 * 原生 `<select>` 的弹出层由系统绘制，无法跟随主题，也会被行宽截断成
 * 裸 id；这里统一用菜单浮层：供应商分组、模型名行、选中勾和「继承」项。
 * 值仍是 `providerId/modelId` 字符串，持久化边界不变。
 */
export function SettingsModelPicker({
  value,
  providers,
  disabled = false,
  inheritLabel,
  placeholderLabel,
  ariaLabel,
  onChange,
  triggerClassName,
  labelClassName,
  menuClassName,
  align = "end",
}: {
  value: string;
  providers: readonly ProviderView[];
  disabled?: boolean;
  /** 传入时在菜单顶部提供空值的「继承」项。 */
  inheritLabel?: string;
  /** 未选择且没有继承项时显示的占位文案。 */
  placeholderLabel?: string;
  ariaLabel: string;
  onChange(value: string): void;
  triggerClassName?: string;
  labelClassName?: string;
  menuClassName?: string;
  align?: "start" | "center" | "end";
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const groups = useMemo(() => modelOptionGroups(providers), [providers]);
  const selectedLabel = useMemo(() => {
    if (value === "") return inheritLabel ?? placeholderLabel ?? t("subagentsSettings.model.select");
    for (const group of groups) {
      const option = group.options.find((item) => item.value === value);
      if (option) return option.label;
    }
    // 失效覆盖值保留原始身份，用户才能定位旧配置（ZCode `resolveSubagentModelLabel`）。
    return value;
  }, [groups, inheritLabel, placeholderLabel, value]);
  const missingValue =
    value.length > 0 &&
    !groups.some((group) => group.options.some((option) => option.value === value));

  function select(next: string) {
    setOpen(false);
    if (next !== value) onChange(next);
  }

  return (
    <div className="relative inline-flex min-w-0">
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${ariaLabel}: ${selectedLabel}`}
        title={selectedLabel}
        onClick={() => setOpen(!open)}
        className={cn(
          "flex h-8 w-fit max-w-52 min-w-0 items-center justify-between gap-2 rounded-lg border border-input-border bg-input px-3 py-1.5 text-left text-ui-base text-foreground outline-none transition-colors",
          "hover:border-input-border-hover hover:bg-input focus-visible:border-input-border-focused disabled:cursor-not-allowed disabled:opacity-60",
          triggerClassName,
        )}
      >
        <span className={cn("min-w-0 truncate", labelClassName)}>{selectedLabel}</span>
        <ChevronDown className="size-3.5 shrink-0 text-foreground-subtle" strokeWidth={1.8} aria-hidden="true" />
      </button>
      <MenuPopover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={triggerRef}
        align={align}
        className={cn("w-64 rounded-xl p-1", menuClassName)}
      >
        {inheritLabel !== undefined ? (
          <>
            <MenuItem selected={value === ""} onSelect={() => select("")}>
              {inheritLabel}
            </MenuItem>
            {groups.length > 0 || missingValue ? <MenuSeparator /> : null}
          </>
        ) : null}
        {groups.map((group) => (
          <div key={group.provider} className="flex min-w-0 flex-col">
            <div className="px-2 py-1 text-ui-sm text-foreground-subtle">{group.provider}</div>
            {group.options.map((option) => {
              const active = option.value === value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="menuitemradio"
                  aria-checked={active}
                  onClick={() => select(option.value)}
                  className={cn(
                    "relative flex min-h-8 w-full min-w-0 items-center gap-2 rounded-md py-1.5 pl-2 pr-8 text-left text-ui-base outline-none transition-colors hover:bg-menu-hover focus-visible:bg-menu-hover",
                    active && "font-medium",
                  )}
                >
                  <span className="min-w-0 flex-1 truncate">{option.label}</span>
                  {active ? <Check className="absolute right-2 size-4 text-foreground-subtle" aria-hidden="true" /> : null}
                </button>
              );
            })}
          </div>
        ))}
        {missingValue ? (
          <>
            <MenuSeparator />
            <div className="flex min-h-8 w-full items-center gap-2 rounded-md px-2 py-1.5 text-ui-base">
              <span className="min-w-0 flex-1 truncate">{value}</span>
              <Check className="size-4 shrink-0 text-foreground-subtle" aria-hidden="true" />
            </div>
          </>
        ) : null}
        {groups.length === 0 && !missingValue && inheritLabel === undefined ? (
          <p role="status" className="px-2 py-3 text-ui-sm text-foreground-subtle">
            {t("subagentsSettings.model.select")}
          </p>
        ) : null}
      </MenuPopover>
    </div>
  );
}