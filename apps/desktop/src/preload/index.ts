import { contextBridge, ipcRenderer } from "electron";
import { PlatformChannels } from "@vela/shared/channels";
import type { PendingApprovalRef } from "@vela/shared";

/**
 * Preload：renderer 与原生能力之间的唯一桥梁。
 *
 * 三条铁律（与 Electron 官方安全建议一致，也与 ZCode 的 preload 做法相同）：
 * 1. 只暴露具名方法，绝不暴露 ipcRenderer 本体——否则 renderer 可以调用任意通道。
 * 2. 不暴露任何文件路径、环境变量或进程信息。
 * 3. 所有入参都在主进程侧重新校验，不信任 renderer 传来的值。
 *
 * MessagePort 的投递需要在这里**中转一次**：
 * 主进程用 `webContents.postMessage(channel, message, [port])` 发来的消息，
 * 只会到达 preload 的 `ipcRenderer`，不会变成页面里的 DOM `message` 事件。
 * 之前注释写成"主进程直接 postMessage 到 window"，于是 renderer 的
 * `window.addEventListener("message")` 永远收不到端口，界面停在
 * "Could not connect to the Vela host process"。
 *
 * 正确路径：preload 收 IPC → 等 renderer 就绪 → `window.postMessage(channel, "*", [port])`
 * 转交给主世界。contextIsolation 下 MessagePort 无法经 contextBridge 序列化传递，
 * 但同一 window 的 postMessage 可以转移它。
 *
 * 为什么需要"等就绪"：Host 通常在窗口加载完成前就 ready，主进程投递端口时
 * renderer 的 `message` 监听还没注册，端口会被浏览器直接丢弃。preload 必须先
 * 缓冲，收到 `ServicePortReady` 后再交付——否则首启必然 30s 超时。
 */
contextBridge.exposeInMainWorld("vela", {
  pickDirectory: (): Promise<string | null> =>
    ipcRenderer.invoke(PlatformChannels.PickDirectory),
  getTheme: (): Promise<"light" | "dark"> =>
    ipcRenderer.invoke(PlatformChannels.GetTheme),
  platform: process.platform,
  approvalNotifications: {
    getEnabled: (): Promise<boolean> => ipcRenderer.invoke(PlatformChannels.GetApprovalAlerts),
    setEnabled: (enabled: boolean): Promise<void> => ipcRenderer.invoke(PlatformChannels.SetApprovalAlerts, enabled),
    onActivated: (handler: (target: PendingApprovalRef) => void): (() => void) => {
      const listener = (_event: unknown, target: PendingApprovalRef) => handler(target);
      ipcRenderer.on(PlatformChannels.ApprovalActivated, listener);
      ipcRenderer.send(PlatformChannels.ApprovalActivationReady);
      return () => ipcRenderer.off(PlatformChannels.ApprovalActivated, listener);
    },
    handled: (target: PendingApprovalRef): void =>
      ipcRenderer.send(PlatformChannels.ApprovalActivationHandled, target),
  },
  showItemInFolder: (absolutePath: string): Promise<void> =>
    ipcRenderer.invoke(PlatformChannels.ShowItemInFolder, absolutePath),
  openPath: (absolutePath: string): Promise<void> =>
    ipcRenderer.invoke(PlatformChannels.OpenPath, absolutePath),
  windowControls: {
    minimize: (): void => ipcRenderer.send(PlatformChannels.WindowMinimize),
    toggleMaximize: (): void =>
      ipcRenderer.send(PlatformChannels.WindowToggleMaximize),
    close: (): void => ipcRenderer.send(PlatformChannels.WindowClose),
    getState: (): Promise<{ maximized: boolean }> =>
      ipcRenderer.invoke(PlatformChannels.WindowGetState),
    onStateChanged: (
      handler: (state: { maximized: boolean }) => void,
    ): (() => void) => {
      const listener = (_event: unknown, state: { maximized: boolean }) =>
        handler(state);
      ipcRenderer.on(PlatformChannels.WindowStateChanged, listener);
      return () =>
        ipcRenderer.off(PlatformChannels.WindowStateChanged, listener);
    },
  },
});

let pendingServicePort: MessagePort | null = null;
let rendererWaitingForPort = false;

function deliverServicePort(): void {
  if (!rendererWaitingForPort || !pendingServicePort) return;
  const port = pendingServicePort;
  pendingServicePort = null;
  // 目标 origin 用 "*"：这里只是把主进程授予的端口转交给同一页面，
  // 页面侧仍会校验 `event.source === window` 与消息标记。
  window.postMessage(PlatformChannels.ServicePort, "*", [port]);
}

ipcRenderer.on(PlatformChannels.ServicePort, (event) => {
  const port = event.ports[0];
  if (!port) return;
  pendingServicePort = port;
  deliverServicePort();
});

window.addEventListener("message", (event) => {
  // 不比 `event.source === window`：preload 处于 isolated world，跨世界取到的
  // WindowProxy 未必与本地 `window` 同一引用。就绪信号只会让 preload 把端口
  // 交给本页面的主世界，没有越权后果。
  if (event.data !== PlatformChannels.ServicePortReady) return;
  rendererWaitingForPort = true;
  deliverServicePort();
});

/** Host 崩溃通知：renderer 需要知道"连接为什么断了"，而不是无限等待。 */
let lastHostExit: { code: number } | undefined;
ipcRenderer.on(PlatformChannels.HostExited, (_event, payload: { code: number }) => {
  lastHostExit = payload;
});
contextBridge.exposeInMainWorld("velaHostEvents", {
  onExited: (handler: (payload: { code: number }) => void) => {
    const listener = (_event: unknown, payload: { code: number }) =>
      handler(payload);
    ipcRenderer.on(PlatformChannels.HostExited, listener);
    if (lastHostExit) handler(lastHostExit);
    return () => ipcRenderer.off(PlatformChannels.HostExited, listener);
  },
});
