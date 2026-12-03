/**
 * 命令中心的命令表（照 ZCode `quickpick/quickPickCommands.ts`）。
 *
 * 只登记 Vela 真实具备的动作：ZCode 的反馈 / 社群 / 产品文档 / 登录 /
 * 扩展日志 / 浏览器与审查标签在 Vela 没有对应服务或面板，不放空按钮
 * （AGENTS.md「不要伪造入口」）。分区沿用 ZCode 的
 * `suggested / chat / navigation / panels / configure / app` 顺序，
 * 空分区自动隐藏。
 */
import {
  FolderOpen,
  MessageCirclePlus,
  MoonIcon,
  PanelLeftClose,
  PanelLeftOpen,
  ServerIcon,
  SettingsIcon,
  SquareTerminalIcon,
  SunIcon,
  WandSparkles,
  type LucideIcon,
} from "lucide-react";
import type { MessageId } from "../i18n/messages.js";

export type CommandCenterCommandSectionId =
  | "suggested"
  | "panels"
  | "configure";

export const COMMAND_CENTER_SECTION_ORDER: CommandCenterCommandSectionId[] = [
  "suggested",
  "panels",
  "configure",
];

export type CommandCenterCommandIcon =
  | "folder"
  | "mcp"
  | "message"
  | "settings"
  | "sidebarClose"
  | "sidebarOpen"
  | "skills"
  | "terminal"
  | "themeDark"
  | "themeLight";

export const COMMAND_CENTER_ICON_BY_KIND: Record<
  CommandCenterCommandIcon,
  LucideIcon
> = {
  folder: FolderOpen,
  mcp: ServerIcon,
  message: MessageCirclePlus,
  settings: SettingsIcon,
  sidebarClose: PanelLeftClose,
  sidebarOpen: PanelLeftOpen,
  skills: WandSparkles,
  terminal: SquareTerminalIcon,
  themeDark: MoonIcon,
  themeLight: SunIcon,
};

export interface CommandCenterCommand {
  id: string;
  sectionId: CommandCenterCommandSectionId;
  titleId: MessageId;
  icon: CommandCenterCommandIcon;
  shortcut?: string;
  keywords: readonly string[];
  disabled?: boolean;
  run: () => void | Promise<void>;
}

export interface CommandCenterCommandHandlers {
  createTask: () => void | Promise<void>;
  openWorkspace: () => void | Promise<void>;
  openSettings: () => void | Promise<void>;
  openSkillsSettings: () => void | Promise<void>;
  openMcpSettings: () => void | Promise<void>;
  switchTheme: () => void;
  toggleSidebar: () => void;
  toggleTerminal: () => void;
  openTerminalTab: () => void;
}

export interface CreateCommandCenterCommandsOptions {
  /** 没有项目时「打开工作区」仍可用；「新任务」由禁用位表达。 */
  canCreateTask: boolean;
  isSidebarVisible: boolean;
  supportsTerminal: boolean;
  /** 当前主题的**目标**色：深色主题下列「切换到浅色」。 */
  themeTarget: "dark" | "light";
  shortcuts: {
    newTask: string;
    toggleSidebar: string;
    toggleTerminal: string;
  };
  handlers: CommandCenterCommandHandlers;
}

/**
 * 构造命令表。关键字同时给中英文，照 ZCode：用户可能用任意一种输入。
 */
export function createCommandCenterCommands({
  canCreateTask,
  isSidebarVisible,
  supportsTerminal,
  themeTarget,
  shortcuts,
  handlers,
}: CreateCommandCenterCommandsOptions): CommandCenterCommand[] {
  const commands: CommandCenterCommand[] = [
    {
      id: "new-task",
      sectionId: "suggested",
      titleId: "quickPick.command.newTask",
      icon: "message",
      shortcut: shortcuts.newTask,
      keywords: ["new", "task", "任务", "新任务", "新建任务"],
      disabled: !canCreateTask,
      run: handlers.createTask,
    },
    {
      id: "open-workspace",
      sectionId: "suggested",
      titleId: "quickPick.command.openWorkspace",
      icon: "folder",
      keywords: ["open", "workspace", "folder", "project", "打开", "文件夹", "项目"],
      run: handlers.openWorkspace,
    },
    {
      id: "toggle-sidebar",
      sectionId: "panels",
      titleId: "quickPick.command.toggleSidebar",
      icon: isSidebarVisible ? "sidebarClose" : "sidebarOpen",
      shortcut: shortcuts.toggleSidebar,
      keywords: ["sidebar", "left sidebar", "toggle sidebar", "侧栏", "侧边栏", "切换侧栏"],
      run: handlers.toggleSidebar,
    },
    {
      id: "toggle-terminal",
      sectionId: "panels",
      titleId: "quickPick.command.toggleTerminal",
      icon: "terminal",
      shortcut: shortcuts.toggleTerminal,
      keywords: ["terminal", "shell", "console", "终端"],
      run: handlers.toggleTerminal,
    },
    {
      id: "add-terminal-tab",
      sectionId: "panels",
      titleId: "quickPick.command.addTerminalTab",
      icon: "terminal",
      keywords: ["add", "terminal", "tab", "new terminal", "添加终端", "终端标签"],
      run: handlers.openTerminalTab,
    },
    {
      id: "settings",
      sectionId: "configure",
      titleId: "quickPick.command.settings",
      icon: "settings",
      keywords: ["settings", "preferences", "配置", "设置"],
      run: handlers.openSettings,
    },
    {
      id: "switch-theme",
      sectionId: "configure",
      titleId:
        themeTarget === "dark"
          ? "quickPick.command.switchThemeToDark"
          : "quickPick.command.switchThemeToLight",
      icon: themeTarget === "dark" ? "themeDark" : "themeLight",
      keywords: ["theme", "dark", "light", "主题", "深色", "浅色"],
      run: handlers.switchTheme,
    },
    {
      id: "skills-settings",
      sectionId: "configure",
      titleId: "quickPick.command.skills",
      icon: "skills",
      keywords: ["skills", "skill", "配置", "技能"],
      run: handlers.openSkillsSettings,
    },
    {
      id: "mcp-settings",
      sectionId: "configure",
      titleId: "quickPick.command.mcpServers",
      icon: "mcp",
      keywords: ["mcp", "server", "servers", "MCP", "服务器"],
      run: handlers.openMcpSettings,
    },
  ];

  // 与 ZCode 同样的过滤：不支持终端的形态下不暴露终端动作。
  return commands.filter(
    (command) =>
      supportsTerminal ||
      (command.id !== "toggle-terminal" && command.id !== "add-terminal-tab"),
  );
}
