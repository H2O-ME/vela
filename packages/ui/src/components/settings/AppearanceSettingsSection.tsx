import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { t } from "../../i18n/messages.js";
import {
  readThemePreference,
  setThemePreference,
  type ThemePreference,
} from "../../lib/theme.js";
import {
  MAX_UI_FONT_SIZE_PX,
  MIN_UI_FONT_SIZE_PX,
  readUiFontSizePx,
  setUiFontSizePx,
} from "../../lib/uiFontSize.js";
import {
  SettingsGroupCard,
  SettingsRow,
  settingsInputClass,
  settingsSelectClass,
} from "./SettingsControls.js";

const THEME_OPTIONS: Array<{
  value: ThemePreference;
  labelId:
    | "settings.themeMode.system"
    | "settings.themeMode.light"
    | "settings.themeMode.dark";
}> = [
  { value: "system", labelId: "settings.themeMode.system" },
  { value: "light", labelId: "settings.themeMode.light" },
  { value: "dark", labelId: "settings.themeMode.dark" },
];

/**
 * 「外观」分区。
 *
 * 结构和文案照 ZCode `AppearanceSectionContent` 的「界面设置」块：
 * 分区标题 + 说明，下面一张卡片放「界面主题」与「界面字号」两行。
 * 偏好都是 renderer 本地状态（localStorage），选择后立即生效，不走 Host。
 */
export function AppearanceSettingsSection({
  highlightedSettingId,
}: {
  /** 搜索定位目标行 id（宿主 searchTarget 派生；缺席不亮）。 */
  highlightedSettingId?: string | null;
} = {}) {
  const [preference, setPreference] = useState<ThemePreference>(() => readThemePreference());
  const [fontSizePx, setFontSizePx] = useState(() => readUiFontSizePx());

  return (
    <div className="min-w-0 space-y-3">
      <div>
        <h3 className="text-ui-lg font-semibold text-[var(--color-foreground)]">
          {t("settings.appearance.interfaceTitle")}
        </h3>
        <p className="mt-1 text-ui-base leading-6 text-[var(--color-foreground-subtle)]">
          {t("settings.appearance.interfaceDescription")}
        </p>
      </div>

      <SettingsGroupCard>
        <SettingsRow
          settingId="appearance-theme"
          searchHighlighted={highlightedSettingId === "appearance-theme"}
          label={t("settings.themeMode")}
          description={t("settings.themeModeDescription")}
          controlLayout="wide"
          control={
            <div className="relative w-[260px] max-w-full">
              <select
                aria-label={t("settings.themeMode")}
                value={preference}
                onChange={(event) => {
                  const next = event.target.value as ThemePreference;
                  setPreference(next);
                  setThemePreference(next);
                }}
                className={`${settingsSelectClass} w-full`}
              >
                {THEME_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {t(option.labelId)}
                  </option>
                ))}
              </select>
              <ChevronDown
                className="pointer-events-none absolute right-2.5 top-1/2 size-4 -translate-y-1/2 text-[var(--color-foreground-subtle)]"
                strokeWidth={1.8}
              />
            </div>
          }
        />
        <SettingsRow
          settingId="appearance-font-size"
          searchHighlighted={highlightedSettingId === "appearance-font-size"}
          label={t("settings.uiFontSize")}
          description={t("settings.uiFontSizeDescription")}
          control={
            <FontSizeInput
              key={fontSizePx}
              value={fontSizePx}
              onChange={(next) => setFontSizePx(setUiFontSizePx(next))}
            />
          }
        />
      </SettingsGroupCard>
    </div>
  );
}

/** 数字输入：失焦或回车提交，Esc 撤销；提交时夹在 12–20px。 */
function FontSizeInput({ value, onChange }: { value: number; onChange(value: number): void }) {
  const [draft, setDraft] = useState(String(value));

  function commit(): void {
    const parsed = draft.trim() === "" ? Number.NaN : Number(draft);
    const next = Number.isFinite(parsed)
      ? Math.min(MAX_UI_FONT_SIZE_PX, Math.max(MIN_UI_FONT_SIZE_PX, Math.round(parsed)))
      : value;
    setDraft(String(next));
    if (next !== value) onChange(next);
  }

  return (
    <div className="relative w-28">
      <input
        type="number"
        inputMode="numeric"
        min={MIN_UI_FONT_SIZE_PX}
        max={MAX_UI_FONT_SIZE_PX}
        step={1}
        value={draft}
        aria-label={t("settings.uiFontSize")}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.currentTarget.blur();
          } else if (event.key === "Escape") {
            // 与 ZCode 一致：只把草稿退回当前值，不移除焦点。
            // 若在这里 blur，onBlur 的 commit 会拿旧草稿再提交一次，撤销失效。
            event.preventDefault();
            setDraft(String(value));
          }
        }}
        className={`${settingsInputClass} pr-8 text-right tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none`}
      />
      <span className="pointer-events-none absolute inset-y-0 right-2 flex items-center text-ui-base text-[var(--color-foreground-subtle)]">
        px
      </span>
    </div>
  );
}
