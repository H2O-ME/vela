import type { BrowserWindow } from "electron";
import { randomUUID } from "node:crypto";
import { existsSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ApprovalActivation, PendingApprovalRef } from "@vela/shared";
import { PlatformChannels } from "@vela/shared/channels";

/** 只有 Host 的新审批能创建通知。渲染层可以修改偏好、确认导航。 */
export function registerApprovalNotifications(
  { app, ipcMain, Notification }: Pick<typeof import("electron"), "app" | "ipcMain" | "Notification">,
  getWindow: () => BrowserWindow | null,
  trustedSender: (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => boolean,
  isTrustedPage: (url: string) => boolean,
): (target: PendingApprovalRef) => void {
  const optOut = join(app.getPath("userData"), "approval-notifications.disabled");
  let enabled = !existsSync(optOut);
  let activation: ApprovalActivation | null = null;

  function activate(target: PendingApprovalRef): void {
    // Electron 的全局回调同时覆盖前台实例、通知中心及冷启动。每次点击只走这一个入口。
    activation = { ...target, activationId: randomUUID() };
    const window = getWindow();
    if (!window || window.isDestroyed()) return; // 冷启动时等 preload 注册后再重送。
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
    if (isTrustedPage(window.webContents.mainFrame.url)) {
      window.webContents.send(PlatformChannels.ApprovalActivated, activation);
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
  ipcMain.on(PlatformChannels.ApprovalActivationHandled, (event, target: Partial<ApprovalActivation> | null) => {
    if (trustedSender(event) && activation && target?.activationId === activation.activationId && target.sessionId === activation.sessionId &&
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
      notice.show();
    } catch {
      console.warn("[vela-main] Could not show Windows approval notification");
    }
  };
}
