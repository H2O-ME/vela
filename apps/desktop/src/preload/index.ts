import { contextBridge, ipcRenderer } from "electron";

/**
 * Preload：renderer 与原生能力之间的唯一桥梁。
 *
 * 三条铁律（与 Electron 官方安全建议一致，也与 ZCode 的 preload 做法相同）：
 * 1. 只暴露具名方法，绝不暴露 ipcRenderer 本体——否则 renderer 可以调用任意通道。
 * 2. 不暴露任何文件路径、环境变量或进程信息。
 * 3. 所有入参都在主进程侧重新校验，不信任 renderer 传来的值。
 *
 * MessagePort 的投递不走这里：它由主进程直接 postMessage 到 window，
 * renderer 在 window 上监听 `message` 事件收取（见 renderer/index.tsx）。
 */
contextBridge.exposeInMainWorld("vela", {
  pickDirectory: (): Promise<string | null> => ipcRenderer.invoke("vela:pick-directory"),
  getTheme: (): Promise<"light" | "dark"> => ipcRenderer.invoke("vela:get-theme"),
  platform: process.platform,
});

/** Host 崩溃通知：renderer 需要知道"连接为什么断了"，而不是无限等待。 */
contextBridge.exposeInMainWorld("velaHostEvents", {
  onExited: (handler: (payload: { code: number }) => void) => {
    const listener = (_event: unknown, payload: { code: number }) => handler(payload);
    ipcRenderer.on("vela:host-exited", listener);
    return () => ipcRenderer.off("vela:host-exited", listener);
  },
});
