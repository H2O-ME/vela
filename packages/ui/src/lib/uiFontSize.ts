/**
 * 界面字号偏好。
 *
 * 对齐 ZCode `lib/uiFontSize.ts`：只改 `--ui-font-size` 这个基准变量，
 * 不动根 font-size。所有 `text-ui-*` 都由它派生，因此文字整体缩放而
 * 图标、间距、圆角保持不变。偏好存 localStorage，属于纯 renderer 状态。
 */
export const DEFAULT_UI_FONT_SIZE_PX = 14;
export const MIN_UI_FONT_SIZE_PX = 12;
export const MAX_UI_FONT_SIZE_PX = 20;

const STORAGE_KEY = "vela.ui-font-size-px";

export function normalizeUiFontSizePx(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(MAX_UI_FONT_SIZE_PX, Math.max(MIN_UI_FONT_SIZE_PX, Math.round(value)))
    : DEFAULT_UI_FONT_SIZE_PX;
}

export function readUiFontSizePx(): number {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null) return DEFAULT_UI_FONT_SIZE_PX;
    const value = Number(raw);
    return normalizeUiFontSizePx(Number.isFinite(value) ? value : undefined);
  } catch {
    return DEFAULT_UI_FONT_SIZE_PX;
  }
}

export function applyUiFontSizePx(fontSizePx: number): void {
  document.documentElement.style.setProperty(
    "--ui-font-size",
    `${normalizeUiFontSizePx(fontSizePx)}px`,
  );
}

export function setUiFontSizePx(fontSizePx: number): number {
  const next = normalizeUiFontSizePx(fontSizePx);
  try {
    window.localStorage.setItem(STORAGE_KEY, String(next));
  } catch {
    // 受限存储下仍应用本次选择，只是下次启动不保留。
  }
  applyUiFontSizePx(next);
  return next;
}
