import { app, ipcMain, Notification, type BrowserWindow } from "electron";
import { existsSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PendingApprovalRef } from "@vela/shared";
import { PlatformChannels } from "@vela/shared/channels";

/** Only a live Host request can create a toast. Renderer IPC can change the
 * preference or acknowledge navigation, but cannot create or approve requests. */
export function registerApprovalNotifications(
  getWindow: () => BrowserWindow | null,
  trustedSender: (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => boolean,
  isTrustedPage: (url: string) => boolean,
): (target: PendingApprovalRef) => void {
  const optOut = join(app.getPath("userData"), "approval-notifications.disabled");
  let enabled = !existsSync(optOut);
  let activation: PendingApprovalRef | null = null;
  let lastActivation: PendingApprovalRef | null = null;

  function activate(target: PendingApprovalRef): void {
    // Windows may deliver both an instance click and a process-wide activation.
    if (lastActivation?.sessionId === target.sessionId && lastActivation.interactionId === target.interactionId) return;
    lastActivation = activation = target;
    const window = getWindow();
    if (!window || window.isDestroyed()) return; // Preload announces readiness after a cold start.
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
    if (isTrustedPage(window.webContents.mainFrame.url)) {
      window.webContents.send(PlatformChannels.ApprovalActivated, target);
    }
  }

  if (process.platform === "win32" && Notification.isSupported()) {
    Notification.handleActivation((details) => {
      if (details.type !== "click" || details.arguments.length > 2048) return;
      const args = new URLSearchParams(details.arguments);
      const sessionId = args.get("velaSession");
      const interactionId = args.get("velaApproval");
      if (sessionId && interactionId) activate({ sessionId, interactionId });
    });
  }

  ipcMain.handle(PlatformChannels.GetApprovalAlerts, (event) => trustedSender(event) && enabled);
  ipcMain.handle(PlatformChannels.SetApprovalAlerts, (event, next: unknown) => {
    if (!trustedSender(event) || typeof next !== "boolean") throw new Error("无效的通知设置");
    if (next === enabled) return;
    if (next) {
      try {
        unlinkSync(optOut);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    } else {
      writeFileSync(optOut, "", { flag: "a" });
    }
    enabled = next;
  });

  ipcMain.on(PlatformChannels.ApprovalActivationReady, (event) => {
    if (activation && trustedSender(event)) {
      event.sender.send(PlatformChannels.ApprovalActivated, activation);
    }
  });
  ipcMain.on(PlatformChannels.ApprovalActivationHandled, (event, target: Partial<PendingApprovalRef> | null) => {
    if (trustedSender(event) && activation && target?.sessionId === activation.sessionId &&
        target.interactionId === activation.interactionId) activation = null;
  });

  return (target) => {
    const window = getWindow();
    if (process.platform !== "win32" || !enabled || !window || window.isDestroyed() ||
        (window.isFocused() && !window.isMinimized()) || !Notification.isSupported()) return;
    try {
      const launch = new URLSearchParams({
        type: "click", velaSession: target.sessionId, velaApproval: target.interactionId,
      }).toString().replaceAll("&", "&amp;");
      const notice = new Notification({
        toastXml: `<toast launch="${launch}"><visual><binding template="ToastGeneric"><text>Vela</text><text>有任务等你批准。点击返回 Vela 查看。</text></binding></visual></toast>`,
      });
      notice.on("failed", () => console.warn("[vela-main] Windows approval notification unavailable"));
      notice.once("click", () => activate(target));
      notice.show();
    } catch {
      console.warn("[vela-main] Could not show Windows approval notification");
    }
  };
}
