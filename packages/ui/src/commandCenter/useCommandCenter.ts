import { useCallback, useMemo, useState } from "react";
import { useVelaStore } from "../store/StoreProvider.js";
import { useCommandCenterCommands } from "./useCommandCenterCommands.js";
import type { SettingsSectionId } from "../lib/settingsPreferences.js";

/**
 * 命令中心在 Workbench 侧的装配（ZCode `App.tsx` 的
 * `commandCenterOpen` 状态 + `quickPickCommands` 的两段职责）。
 *
 * 拆成 hook 有两个原因：Workbench 已接近 600 行上限；命令中心的打开态、
 * 命令表、「最近变更」数据源三者同生共死，放在一起才有唯一所有者。
 */
export function useCommandCenter({
  isSidebarVisible,
  supportsTerminal,
  onOpenSettings,
  onToggleSidebar,
  onToggleTerminal,
  onOpenTerminalTab,
}: {
  isSidebarVisible: boolean;
  supportsTerminal: boolean;
  onOpenSettings(section?: SettingsSectionId): void;
  onToggleSidebar(): void;
  onToggleTerminal(): void;
  onOpenTerminalTab(): void;
}) {
  const [open, setOpen] = useState(false);
  const rows = useVelaStore((state) => open ? state.rows : null);

  const commands = useCommandCenterCommands({
    isSidebarVisible,
    supportsTerminal,
    onOpenSettings,
    onToggleSidebar,
    onToggleTerminal,
    onOpenTerminalTab,
  });

  /**
   * 最近一个带文件变更的轮次：命令中心「最近变更」的数据源。
   *
   * 从已渲染的 `turnHeader.fileChanges` 聚合值反查，不再额外发 RPC——
   * 逐文件明细只在命令中心真正打开时才查（ZCode 的
   * `activeTaskChangeSummary` 同职责，它同样取自快照而非重新拉取）。
   */
  const latestChangedTurnId = useMemo(() => {
    if (!rows) return null;
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const row = rows[index];
      if (row?.kind === "turnHeader" && row.fileChanges?.files) {
        return row.turnId;
      }
    }
    return null;
  }, [rows]);

  const openCommandCenter = useCallback(() => setOpen(true), []);
  // 照 ZCode `App.handleOpenQuickPick`：`CmdOrCtrl+K` / `CmdOrCtrl+Shift+P`
  // 是 toggle，再按一次关闭（不是仅打开）。
  const toggleCommandCenter = useCallback(() => setOpen((value) => !value), []);

  return {
    open,
    setOpen,
    openCommandCenter,
    toggleCommandCenter,
    commands,
    latestChangedTurnId,
  };
}
