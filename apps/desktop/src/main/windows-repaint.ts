import type { BrowserWindow } from "electron";

/**
 * Windows 遮挡重绘补丁（照 ZCode `desktopWindowChrome.attachWindowsWindowRepaint`）。
 *
 * Chromium 的 Windows 遮挡检测（native window occlusion）会把被完全覆盖的窗口
 * 标记为 occluded 并停止提交帧；部分驱动组合下切回前台时遮挡状态不重算，
 * 画面停留在最后一帧。`resized` / `show` / `focus` 三个事件后强制重绘一帧
 * （有界双帧：立即一次 + 32ms 后一次），等价于用户手动拖动窗口的恢复动作，
 * 不 reload renderer、不打断会话。其它平台无此问题，直接跳过。
 */
export function attachWindowsWindowRepaint(targetWindow: BrowserWindow): void {
  if (process.platform !== "win32") {
    return;
  }

  let pendingRepaintTimer: ReturnType<typeof setTimeout> | null = null;
  const repaint = (): void => {
    if (targetWindow.isDestroyed() || targetWindow.webContents.isDestroyed()) {
      return;
    }
    targetWindow.webContents.invalidate();
  };

  const scheduleRepaint = (): void => {
    repaint();
    if (pendingRepaintTimer !== null) {
      clearTimeout(pendingRepaintTimer);
    }
    pendingRepaintTimer = setTimeout(() => {
      pendingRepaintTimer = null;
      repaint();
    }, 32);
  };

  targetWindow.on("resized", scheduleRepaint);
  targetWindow.on("show", scheduleRepaint);
  targetWindow.on("focus", scheduleRepaint);
}
