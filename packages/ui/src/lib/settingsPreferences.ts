/**
 * 设置页分区记忆（照 ZCode `lib/settingsNavigation.ts` 的
 * `SETTINGS_LAST_SECTION_STORAGE_KEY`，Vela key 前缀换成 `vela.`）。
 *
 * ZCode 首挂载即写入；读回时校验枚举，历史值不在当前分区集合时回落 general，
 * 不做旧值迁移（Vela 的分区集合自上线起未变更过）。
 */
import type { SettingsSectionId } from "../components/settings/SettingsSearch.js";

const LAST_SECTION_KEY = "vela.settings-last-section";

const SECTION_IDS: readonly SettingsSectionId[] = [
  "general",
  "appearance",
  "modelProvider",
  "archives",
];

export function readLastSettingsSection(fallback: SettingsSectionId = "general"): SettingsSectionId {
  try {
    const raw = window.localStorage.getItem(LAST_SECTION_KEY);
    return SECTION_IDS.find((section) => section === raw) ?? fallback;
  } catch {
    return fallback;
  }
}

export function writeLastSettingsSection(section: SettingsSectionId): void {
  try {
    window.localStorage.setItem(LAST_SECTION_KEY, section);
  } catch {
    // 隐私模式等存储不可用场景：分区记忆只是便利功能，静默放弃。
  }
}
