import { useRef, useState } from "react";
import { Brain, ChevronDown } from "lucide-react";
import { cn } from "../../lib/cn.js";
import { t } from "../../i18n/messages.js";
import type { ThoughtOption } from "../../lib/modelThoughtOption.js";
import {
  getThoughtLevelLabel,
  isNoThoughtLevel,
} from "../../lib/thoughtLevelOptions.js";
import { settingsSelectClass } from "./SettingsControls.js";
import { MenuItem, MenuPopover } from "../ui/menu-popover.js";

/**
 * 推理档位控件（照 ZCode `chat-input-toolbar/ThoughtLevelCycleControl.tsx`）。
 *
 * 判定逻辑逐条照搬：档位顺序取目录声明顺序不排序；当前值不在列表里时按
 * `showInvalidCurrentValue` 原样显示；单档位走 fixed 分支不画箭头；进度条只数
 * 非「关闭档」的档位（关闭档与未选都算 0 进度）。
 *
 * 呈现层用与模型选择器一致的菜单浮层承接 Radix Select 的交互，
 * 不再使用系统原生下拉（原生弹出层无法跟随主题）。
 */
export function ThoughtLevelCycleControl({
  option,
  disabled,
  showInvalidCurrentValue = false,
  onChange,
  className,
}: {
  option: ThoughtOption;
  disabled?: boolean;
  showInvalidCurrentValue?: boolean;
  onChange(value: string): void;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const entries = option.options;
  const selectedEntryIndex = entries.findIndex(
    (entry) => entry.value === option.currentValue,
  );
  const currentValueIsValid = selectedEntryIndex >= 0;
  const shouldShowInvalidCurrentValue =
    showInvalidCurrentValue &&
    !currentValueIsValid &&
    Boolean(option.currentValue.trim());
  const currentIndex = Math.max(0, selectedEntryIndex);
  const currentEntry = entries[currentIndex] ?? entries[0];
  const isFixedThoughtLevel = entries.length === 1 && currentValueIsValid;
  const currentLabel = shouldShowInvalidCurrentValue
    ? option.currentValue
    : currentValueIsValid && currentEntry
      ? getThoughtLevelLabel(currentEntry.value)
      : t("chat.toolbar.thoughtLevel.placeholder");

  const thinkingEntries = entries.filter((entry) => !isNoThoughtLevel(entry));
  const activeDotCount =
    !currentValueIsValid || !currentEntry || isNoThoughtLevel(currentEntry)
      ? 0
      : thinkingEntries.indexOf(currentEntry) + 1;
  const dotCount = Math.max(1, thinkingEntries.length);
  const progressPercent = (activeDotCount / dotCount) * 100;

  if (entries.length === 0 || !currentEntry) return null;

  const triggerContent = (
    <>
      <Brain className="pointer-events-none size-4 shrink-0 text-current" aria-hidden="true" />
      <span
        className="relative h-4 w-1 shrink-0 overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--color-foreground)_10%,transparent)]"
        aria-hidden="true"
      >
        <span
          className="absolute bottom-0 left-0 w-full rounded-full bg-[var(--color-success)] transition-[height] duration-300"
          style={{ height: `${progressPercent}%` }}
        />
      </span>
      <span className="min-w-0 truncate">{currentLabel}</span>
    </>
  );

  if (isFixedThoughtLevel) {
    return (
      <span
        className={cn(
          "inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2 text-ui-base text-[var(--color-foreground)]",
          className,
        )}
        title={t("chat.toolbar.thoughtLevel.tooltip")}
        aria-label={currentLabel}
      >
        {triggerContent}
      </span>
    );
  }

  const commit = (next: string) => {
    setOpen(false);
    if (next !== option.currentValue) onChange(next);
  };

  return (
    <span
      className={cn("relative inline-flex min-w-0 items-center", className)}
      title={t("chat.toolbar.thoughtLevel.tooltip")}
    >
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("chat.toolbar.thoughtLevel.label")}
        onClick={() => setOpen(!open)}
        className={cn(
          settingsSelectClass,
          "flex h-8 w-auto min-w-0 items-center gap-1.5 pl-2 pr-7 text-left",
        )}
      >
        {triggerContent}
      </button>
      <ChevronDown
        className="pointer-events-none absolute right-2 top-1/2 size-3.5 -translate-y-1/2 text-[var(--color-foreground-subtle)]"
        strokeWidth={1.8}
        aria-hidden="true"
      />
      <MenuPopover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={triggerRef}
        align="end"
        className="w-36 rounded-xl p-1"
      >
        {shouldShowInvalidCurrentValue ? (
          <MenuItem selected onSelect={() => commit(option.currentValue)}>
            {option.currentValue}
          </MenuItem>
        ) : null}
        {option.currentValue.length === 0 ? (
          <MenuItem selected onSelect={() => setOpen(false)}>
            {t("chat.toolbar.thoughtLevel.placeholder")}
          </MenuItem>
        ) : null}
        {entries.map((entry) => (
          <MenuItem
            key={entry.value}
            selected={entry.value === option.currentValue}
            onSelect={() => commit(entry.value)}
          >
            {getThoughtLevelLabel(entry.value)}
          </MenuItem>
        ))}
      </MenuPopover>
    </span>
  );
}