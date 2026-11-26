/**
 * 界面主题偏好。
 *
 * ZCode 的主题偏好是"浅色 / 深色 / 系统"三态；Vela 只跟随系统会让人无法在
 * 浅色系统上使用深色界面，因此把偏好存到 localStorage（纯 renderer 状态，
 * 不需要跨进程 RPC）。
 *
 * 应用主题 = 切换 `<html class="dark">`，并把窗口根底色（`background-win-alt`）
 * 同步写成内联值。根底色来自 index.html 的首屏内联样式，那条规则未分层、
 * 优先级高于 `@layer base`，不同步覆盖会让强制主题时外沿留白颜色错位。
 */
export type ThemePreference = "system" | "light" | "dark";

const STORAGE_KEY = "vela.theme-preference";

export function readThemePreference(): ThemePreference {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return value === "light" || value === "dark" ? value : "system";
  } catch {
    return "system";
  }
}

export function resolveThemeMode(
  preference: ThemePreference,
  systemDark: boolean,
): "light" | "dark" {
  if (preference === "system") return systemDark ? "dark" : "light";
  return preference;
}

export function applyThemePreference(preference: ThemePreference): void {
  const systemDark =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches;
  const dark = resolveThemeMode(preference, systemDark) === "dark";
  document.documentElement.classList.toggle("dark", dark);

  const winAlt = dark ? "#2b2b2b" : "#ececee";
  document.documentElement.style.backgroundColor = winAlt;
  if (document.body) document.body.style.backgroundColor = winAlt;
  const root = document.getElementById("root");
  if (root) root.style.backgroundColor = winAlt;
}

export function setThemePreference(preference: ThemePreference): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, preference);
  } catch {
    // 隐私模式/受限存储下仍应用本次选择，只是下次启动不保留。
  }
  applyThemePreference(preference);
}

/** 系统主题变化时只在"跟随系统"下重算；返回取消订阅函数。 */
export function watchSystemTheme(): () => void {
  if (typeof window.matchMedia !== "function") return () => {};
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const onChange = () => {
    if (readThemePreference() === "system") applyThemePreference("system");
  };
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}