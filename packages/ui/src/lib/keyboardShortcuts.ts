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
export function matchesShortcut(
  event: KeyboardEvent,
  code: "KeyB" | "KeyK" | "KeyN" | "KeyP" | "Comma",
): boolean {
  return event.code === code;
}

/**
 * 快捷键噪声过滤（照 ZCode `shortcuts/bindings.ts` 的 `isShortcutEventNoise`）：
 * reject 长按 repeat、输入法合成期（isComposing / keyCode 229）、
 * 以及已被其他处理器 preventDefault 的事件。所有应用级快捷键入口
 * （命令中心、侧栏、设置搜索、工具栏）必须先过这道闸，
 * 避免 IME 拼音上屏时误触发、长按连发重复执行。
 */
export function isShortcutEventNoise(event: KeyboardEvent): boolean {
  if (event.repeat) return true;
  if (event.isComposing) return true;
  if (event.defaultPrevented) return true;
  // keyCode 229 是 IME 合成中的占位值（部分浏览器 isComposing 不可靠时兜底）。
  if (event.keyCode === 229) return true;
  return false;
}
