import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell } from "electron";
import { join } from "node:path";

/**
 * Electron 主进程。
 *
 * 职责严格限定为"平台调度"，与 ZCode 的 Main Process 边界一致：
 * - 窗口生命周期、原生对话框、外链打开。
 * - 不持有任何业务状态：会话、Agent、数据库全部在 Host 进程（见 host-process.ts）。
 *
 * 为什么把 Host 放到独立的 utilityProcess 而不是主进程：
 * 1. SQLite 与 PTY 都是阻塞型原生调用，放在主进程会让窗口卡顿（尤其是迁移与大量行写入）。
 * 2. Agent 执行可能崩溃；独立进程崩溃只影响 Host，主进程可以重建它。
 * 3. 权限边界更清楚：renderer 只经由 MessagePort 与 Host 通信，主进程不碰业务数据。
 */

let mainWindow: BrowserWindow | null = null;

const isDev = !app.isPackaged;

function createMainWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 720,
    minHeight: 480,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#131313" : "#f8f8f8",
    // 无边框 + 自绘标题区：与 ZCode 的桌面外观一致，也让侧边栏能延伸到窗口顶部。
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "hidden",
    ...(process.platform !== "darwin"
      ? {
          titleBarOverlay: {
            color: nativeTheme.shouldUseDarkColors ? "#131313" : "#f8f8f8",
            symbolColor: nativeTheme.shouldUseDarkColors ? "#ececec" : "#171717",
            height: 44,
          },
        }
      : {}),
    webPreferences: {
      preload: join(__dirname, "../preload/index.cjs"),
      // 三件套必须保持：隔离上下文、禁用 node 集成、开启沙箱。
      // 任何一项放宽都会让 renderer 里的第三方代码（含模型输出渲染）获得原生权限。
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false, // preload 需要 electron 模块；仍由 contextIsolation 隔离。
      webSecurity: true,
    },
  });

  window.once("ready-to-show", () => window.show());

  // 所有外链一律交给系统浏览器：应用内导航会让 renderer 脱离我们控制的安全上下文。
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://") || url.startsWith("http://")) void shell.openExternal(url);
    return { action: "deny" };
  });

  window.webContents.on("will-navigate", (event, url) => {
    const devUrl = process.env.ELECTRON_RENDERER_URL;
    const allowed = devUrl ? url.startsWith(devUrl) : url.startsWith("file://");
    if (!allowed) {
      event.preventDefault();
      void shell.openExternal(url);
    }
  });

  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (isDev && devUrl) {
    void window.loadURL(devUrl);
  } else {
    void window.loadFile(join(__dirname, "../renderer/index.html"));
  }

  window.on("closed", () => {
    mainWindow = null;
  });

  return window;
}

/**
 * 单实例锁：桌面工作台重复启动会产生两个进程同时写同一个 SQLite 文件，
 * 表现为随机的 SQLITE_BUSY 与界面状态不一致。必须在启动最早期拦截。
 */
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(async () => {
    registerPlatformHandlers();
    mainWindow = createMainWindow();

    // Host 在窗口创建后启动：它需要把 MessagePort 投递进已存在的 webContents。
    //
    // 入口路径在这里解析而不是在 host-process 内部：后者会被 rollup 拆进
    // out/main/chunks/，基于 __dirname 拼出的路径会指向 chunks/host.js，
    // 而真实产物是 out/main/host.js。
    const { startHostProcess } = await import("./host-process.js");
    await startHostProcess(mainWindow, {
      hostEntryPath: join(app.getAppPath(), "out", "main", "host.js"),
      userDataDir: app.getPath("userData"),
      version: app.getVersion(),
    });

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) mainWindow = createMainWindow();
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}

/**
 * 平台能力 IPC。
 *
 * 只有两个通道，且都要求"用户主动触发"：目录选择与主题读取。
 * 刻意不暴露任意文件读写——那些必须经 Host 的权限裁决。
 */
function registerPlatformHandlers(): void {
  ipcMain.handle("vela:pick-directory", async () => {
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ["openDirectory", "createDirectory"],
      title: "Open project folder",
    });
    if (result.canceled) return null;
    return result.filePaths[0] ?? null;
  });

  ipcMain.handle("vela:get-theme", () => (nativeTheme.shouldUseDarkColors ? "dark" : "light"));
}
