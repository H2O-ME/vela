import { useMemo } from "react";
import { useVelaStore } from "../store/StoreProvider.js";
import { useAddProject } from "../lib/useAddProject.js";
import {
  readThemePreference,
  resolveThemeMode,
  setThemePreference,
} from "../lib/theme.js";
import { isMacPlatform } from "../lib/keyboardShortcuts.js";
import {
  createCommandCenterCommands,
  type CommandCenterCommand,
} from "./commandCenterCommands.js";

/**
 * 命令表的 Vela 装配（照 ZCode `App.tsx` 里 `createQuickPickCommands` 的
 * handlers 映射）。
 *
 * 命令表本身是纯函数（`commandCenterCommands.ts`），这里只负责把 store 动作
 * 与宿主回调接上，并在依赖变化时重建。ZCode 同样用 useMemo 钉住闭包，
 * 避免每次渲染换身份导致列表重建。
 */
export function useCommandCenterCommands({
  isSidebarVisible,
  supportsTerminal,
  onOpenSettings,
  onToggleSidebar,
  onToggleTerminal,
  onOpenTerminalTab,
}: {
  isSidebarVisible: boolean;
  supportsTerminal: boolean;
  onOpenSettings(section?: "general" | "skills" | "mcp"): void;
  onToggleSidebar(): void;
  onToggleTerminal(): void;
  onOpenTerminalTab(): void;
}): CommandCenterCommand[] {
  const activeProjectId = useVelaStore((state) => state.activeProjectId);
  const startNewTask = useVelaStore((state) => state.startNewTask);
  const { addProject } = useAddProject();

  return useMemo(() => {
    const isMac = isMacPlatform();
    const primary = isMac ? "⌘" : "Ctrl+";
    // ZCode 的 themeTarget 是"点下去会切到哪一色"：深色时给"切换到浅色"。
    const themeTarget: "dark" | "light" =
      resolveThemeMode(
        readThemePreference(),
        typeof window.matchMedia === "function" &&
          window.matchMedia("(prefers-color-scheme: dark)").matches,
      ) === "dark"
        ? "light"
        : "dark";

    return createCommandCenterCommands({
      canCreateTask: activeProjectId !== null,
      isSidebarVisible,
      supportsTerminal,
      themeTarget,
      shortcuts: {
        newTask: `${primary}N`,
        toggleSidebar: `${primary}B`,
        toggleTerminal: `${primary}\``,
      },
      handlers: {
        createTask: () => {
          if (activeProjectId) void startNewTask();
        },
        openWorkspace: () => void addProject(),
        openSettings: () => onOpenSettings(),
        openSkillsSettings: () => onOpenSettings("skills"),
        openMcpSettings: () => onOpenSettings("mcp"),
        switchTheme: () => setThemePreference(themeTarget),
        toggleSidebar: onToggleSidebar,
        toggleTerminal: onToggleTerminal,
        openTerminalTab: onOpenTerminalTab,
      },
    });
  }, [
    activeProjectId,
    addProject,
    isSidebarVisible,
    onOpenSettings,
    onOpenTerminalTab,
    onToggleSidebar,
    onToggleTerminal,
    startNewTask,
    supportsTerminal,
  ]);
}
