import { useCallback, useState } from "react";
import { usePresence } from "./usePresence.js";
import type { SettingsSectionId } from "../components/settings/SettingsSearch.js";

/**
 * 设置页的打开态与目标分区（ZCode `App.tsx` 的 `settingsOpen` +
 * `pendingSettingsPluginIntent` 两段职责）。
 *
 * 命令中心的「技能 / MCP 服务器」入口要直接落到某个分区，分区必须在
 * 设置页挂载前写好——设置页只在首挂载读一次 `initialSection`。
 * 拆成 hook 是因为 Workbench 已到 600 行上限，而这段状态与布局无关。
 */
export function useSettingsOverlay(): {
  open: boolean;
  section: SettingsSectionId | undefined;
  /** `/settings` 斜杠命令与侧栏入口：沿用上次停留的分区。 */
  openSettings(): void;
  /** 直达某个分区（命令中心的技能 / MCP 入口）。 */
  openSettingsAt(section?: SettingsSectionId): void;
  closeSettings(): void;
  /** 退出动画（ZCode Dialog 关闭 100ms 淡出），结束后才卸载。 */
  presence: { mounted: boolean; exiting: boolean };
} {
  const [open, setOpen] = useState(false);
  const [section, setSection] = useState<SettingsSectionId | undefined>(
    undefined,
  );

  const openSettings = useCallback(() => setOpen(true), []);
  const openSettingsAt = useCallback((next?: SettingsSectionId) => {
    setSection(next);
    setOpen(true);
  }, []);
  const closeSettings = useCallback(() => {
    setOpen(false);
    // 分区意图只服务一次打开；清掉后下次普通入口回到上次停留的分区。
    setSection(undefined);
  }, []);

  const presence = usePresence(open, 150);
  return { open, section, openSettings, openSettingsAt, closeSettings, presence };
}
