import { useState } from "react";
import { Check, Monitor, Moon, Sun } from "lucide-react";
import { cn } from "../../lib/cn.js";
import { t, type MessageId } from "../../i18n/messages.js";
import {
  readThemePreference,
  resolveThemeMode,
  setThemePreference,
  type ThemePreference,
} from "../../lib/theme.js";

const OPTIONS: Array<{
  value: ThemePreference;
  labelId: MessageId;
  descriptionId: MessageId;
  icon: typeof Sun;
}> = [
  { value: "system", labelId: "settings.themeMode.system", descriptionId: "vela.settings.themeMode.systemDescription", icon: Monitor },
  { value: "light", labelId: "settings.themeMode.light", descriptionId: "vela.settings.themeMode.lightDescription", icon: Sun },
  { value: "dark", labelId: "settings.themeMode.dark", descriptionId: "vela.settings.themeMode.darkDescription", icon: Moon },
];

/**
 * 「外观」分区。
 *
 * 偏好是 renderer 本地状态（localStorage），选择后立即切换 `<html class="dark">`，
 * 不需要经过 Host —— 主题不影响任何业务状态。
 */
export function AppearanceSettingsSection() {
  const [preference, setPreference] = useState<ThemePreference>(() => readThemePreference());
  const systemDark =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches;
  const effectiveMode = resolveThemeMode(preference, systemDark);

  function choose(value: ThemePreference): void {
    setPreference(value);
    setThemePreference(value);
  }

  return (
    <div className="space-y-4">
      <p className="text-ui-base leading-6 text-[var(--color-foreground-subtle)]">
        {t("vela.settings.appearanceDescription")}
      </p>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {OPTIONS.map((option) => {
          const active = preference === option.value;
          const Icon = option.icon;
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={active}
              onClick={() => choose(option.value)}
              className={cn(
                "relative flex min-h-28 flex-col items-start gap-2 rounded-xl border p-4 text-left transition-colors",
                active
                  ? "border-[var(--color-foreground)]/40 bg-[var(--color-selected)]"
                  : "border-[var(--color-border)] bg-[var(--color-card)] hover:border-[var(--color-border-hover)]",
              )}
            >
              <span className="flex size-7 items-center justify-center rounded-lg bg-[var(--color-surface)] text-[var(--color-foreground-subtle)]">
                <Icon className="size-4" strokeWidth={1.8} />
              </span>
              <span className="text-ui-base font-medium text-[var(--color-foreground)]">
                {t(option.labelId)}
              </span>
              <span className="text-ui-sm leading-5 text-[var(--color-foreground-subtle)]">
                {t(option.descriptionId)}
              </span>
              {active ? (
                <Check
                  className="absolute right-3 top-3 size-4 text-[var(--color-foreground)]"
                  strokeWidth={2}
                />
              ) : null}
            </button>
          );
        })}
      </div>

      <p className="text-ui-sm text-[var(--color-foreground-subtlest)]">
        {t("settings.themeModeDescription")}
        {preference === "system"
          ? ` · ${t("settings.themeMode.system")}：${effectiveMode === "dark" ? t("settings.themeMode.dark") : t("settings.themeMode.light")}`
          : null}
      </p>
    </div>
  );
}
