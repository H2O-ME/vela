/**
 * 平台快捷键判定。
 *
 * 对齐 ZCode `lib/keyboardShortcuts.ts`：macOS 只认 Cmd，Windows/Linux 只认 Ctrl。
 * 旧实现用 `ctrlKey || metaKey`，在 macOS 上把 Ctrl 组合也当快捷键，
 * 与系统/终端习惯冲突；同时用 `event.code` 而不是 `event.key`，
 * 避免输入法或键盘布局改写 key 后快捷键失效。
 */
export function isMacPlatform(): boolean {
  const root = document.documentElement;
  if (root.classList.contains("platform-darwin")) return true;
  if (root.classList.contains("platform-win32") || root.classList.contains("platform-linux")) {
    return false;
  }
  return typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);
}

/** 主修饰键：macOS = Cmd，其他平台 = Ctrl；不允许两者混用。 */
export function isPrimaryModifier(event: KeyboardEvent): boolean {
  return isMacPlatform()
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
}

/** 快捷键匹配：code 与物理键位绑定，不受输入法/布局影响。 */
export function matchesShortcut(event: KeyboardEvent, code: "KeyB" | "KeyK" | "KeyN"): boolean {
  return event.code === code;
}
