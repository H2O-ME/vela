/**
 * composer 工具栏快捷键（照 ZCode `v4/composer/toolbarShortcuts.ts`）。
 *
 * Ctrl/Cmd+M 打开模型菜单、Ctrl/Cmd+Shift+M 循环权限模式、
 * Ctrl/Cmd+T 循环推理档位。判定与取值是纯函数，便于钉住 ZCode 的顺序语义。
 */
export type ToolbarShortcut = "model" | "mode" | "thought";

export function getChatToolbarShortcutKey(event: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey?: boolean;
  repeat?: boolean;
  isComposing?: boolean;
}): ToolbarShortcut | null {
  // 照 ZCode `shortcutCommands.ts`：这三个是显式 Ctrl（mac 上也是 Ctrl，
  // 因为 Cmd+M 会被系统最小化截获），修饰键必须精确匹配。
  // 同时拒绝 Alt（AltGr 会同时带 Ctrl）、长按 repeat 与输入法合成态。
  if (!event.ctrlKey || event.metaKey || event.altKey) return null;
  if (event.repeat === true || event.isComposing === true) return null;
  const key = event.key.toLowerCase();
  if (key === "m") return event.shiftKey ? "mode" : "model";
  if (key === "t" && !event.shiftKey) return "thought";
  return null;
}

/** 循环取值：到末尾回到首项（ZCode getNextConfigSelectValue 同语义）。 */
export function getNextConfigSelectValue<T>(
  values: readonly T[],
  current: T | undefined,
): T | undefined {
  if (values.length === 0) return undefined;
  const index = current === undefined ? -1 : values.indexOf(current);
  return values[(index + 1) % values.length];
}
