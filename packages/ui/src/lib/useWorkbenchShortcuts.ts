import { useEffect, useRef } from "react";
import { isPrimaryModifier, isShortcutEventNoise, matchesShortcut } from "./keyboardShortcuts.js";

/**
 * 工作台全局快捷键（从 Workbench 拆出 —— 单文件超出架构 600 行上限）。
 *
 * - Ctrl/Cmd+B：侧栏开关（ZCode `toggleSidebar`）；
 * - Ctrl/Cmd+K / Ctrl/Cmd+Shift+P：命令中心开关（ZCode `openCommandCenter` 双绑定）；
 * - Ctrl/Cmd+,：打开设置（ZCode `App.tsx` openSettings 系统惯例）。
 *
 * 设置页打开时除 Ctrl/Cmd+, 外不响应（页面内 Ctrl/Cmd+K 归页内搜索），
 * 避免覆盖层背后的工作区被快捷键意外改动。
 */
export function useWorkbenchShortcuts({
  settingsOpen,
  onOpenSettings,
  onToggleSidebar,
  onToggleCommandCenter,
}: {
  settingsOpen: boolean;
  onOpenSettings(): void;
  onToggleSidebar(): void;
  onToggleCommandCenter(): void;
}): void {
  const depsRef = useRef({ settingsOpen, onOpenSettings, onToggleSidebar, onToggleCommandCenter });
  depsRef.current = { settingsOpen, onOpenSettings, onToggleSidebar, onToggleCommandCenter };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (isShortcutEventNoise(event)) return;
      if (event.altKey || !isPrimaryModifier(event)) return;
      const overlay = event.target instanceof Element && event.target.closest('[role="dialog"], [role="menu"]');
      if (overlay && !overlay.hasAttribute("data-command-center")) return;
      if (overlay && event.code !== "KeyK" && event.code !== "KeyP") return;
      const { settingsOpen: isSettingsOpen, onOpenSettings: openSettingsAction, onToggleSidebar: toggleSidebar, onToggleCommandCenter: toggleCommandCenter } =
        depsRef.current;
      if (!event.shiftKey && matchesShortcut(event, "Comma")) {
        event.preventDefault();
        if (!isSettingsOpen) openSettingsAction();
        return;
      }
      if (isSettingsOpen) return;
      if (!event.shiftKey && matchesShortcut(event, "KeyB")) {
        event.preventDefault();
        toggleSidebar();
        return;
      }
      if (
        (!event.shiftKey && matchesShortcut(event, "KeyK")) ||
        (event.shiftKey && matchesShortcut(event, "KeyP"))
      ) {
        event.preventDefault();
        toggleCommandCenter();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
