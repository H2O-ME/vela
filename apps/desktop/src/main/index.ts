import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeTheme,
  screen,
  shell,
} from "electron";
import { isAbsolute, join, normalize } from "node:path";
import { realpath } from "node:fs/promises";
import { PlatformChannels } from "@vela/shared/channels";
import {
  confirmExecutableOpen,
  isExecutableFilePath,
} from "./file-open-guard.js";
import {
  attachWindowStatePersistence,
  readPersistedWindowState,
  resolveWindowState,
  writePersistedWindowState,
} from "./window-state.js";
import { attachWindowsWindowRepaint } from "./windows-repaint.js";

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
/** 当前窗口的 Host 句柄；renderer reload / macOS 重开窗口时用它重新 attach。 */
let hostHandle: {
  attachToWindow(window: BrowserWindow): Promise<void>;
} | null = null;

const isDev = !app.isPackaged;

function createMainWindow(
  persisted: Awaited<ReturnType<typeof readPersistedWindowState>>,
): BrowserWindow {
  // 恢复上次窗口状态（照 ZCode desktopWindowSize）：按当前工作区夹取，
  // 显示器变更（拔显示器/换分辨率）时旧尺寸不会被还原成出屏窗口。
  const initialSize = resolveWindowState(
    persisted,
    screen.getPrimaryDisplay().workAreaSize,
  );
  const window = new BrowserWindow({
    width: initialSize.width,
    height: initialSize.height,
    minWidth: 720,
    minHeight: 480,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#262626" : "#e5e5e5",
    // 无边框 + 自绘标题区：与 ZCode 的桌面外观一致，也让侧边栏能延伸到窗口顶部。
    // Windows/Linux 不再使用原生 titleBarOverlay：窗控由 renderer 按 ZCode 的
    // Side Header / WorkspaceHeader 布局自绘，避免系统按钮浮在 Files 标签栏上。
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "hidden",
    webPreferences: {
      preload: join(__dirname, "../preload/index.cjs"),
      // 安全三件套全部开启：隔离上下文、禁用 node 集成、启用沙箱。
      // 任何一项放宽都会让 renderer 里的第三方代码（含模型输出渲染）获得原生权限。
      // 沙箱下的 preload 仍可使用 `electron` 的 contextBridge / ipcRenderer
      // 与只读的 `process.platform`，因此不需要关掉它。
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  window.once("ready-to-show", () => window.show());

  if (initialSize.maximized) window.maximize();

  // 尺寸持久化：防抖 250ms（resize 高频），maximize/unmaximize 立即写。
  attachWindowStatePersistence(
    window,
    (state) => writePersistedWindowState(app.getPath("userData"), state),
    (error) => console.error("[vela-main] window state save failed", error),
  );
  // Windows 遮挡检测的"切回前台停在最后一帧"补丁（照 ZCode attachWindowsWindowRepaint）。
  attachWindowsWindowRepaint(window);

  // 自绘窗控需要知道最大化状态才能切换图标；跟随窗口事件推送。
  const sendWindowState = (): void => {
    if (window.isDestroyed()) return;
    window.webContents.send(PlatformChannels.WindowStateChanged, {
      maximized: window.isMaximized(),
    });
  };
  window.on("maximize", sendWindowState);
  window.on("unmaximize", sendWindowState);

  // 所有外链一律交给系统浏览器：应用内导航会让 renderer 脱离我们控制的安全上下文。
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://") || url.startsWith("http://"))
      void shell.openExternal(url);
    return { action: "deny" };
  });

  window.webContents.on("will-navigate", (event, url) => {
    if (isAllowedNavigation(url, process.env.ELECTRON_RENDERER_URL)) return;
    event.preventDefault();
    // 只把 http(s) 交给系统浏览器；file: / 自定义 scheme 一律丢弃。
    if (url.startsWith("https://") || url.startsWith("http://"))
      void shell.openExternal(url);
  });

  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (isDev && devUrl) {
    void window.loadURL(devUrl);
  } else {
    void window.loadFile(join(__dirname, "../renderer/index.html"));
  }

  // renderer reload / macOS 重开窗口：Host 仍在运行，重新牵一条 MessagePort。
  // 首次加载时 Host 尚未启动（hostHandle 为空），由 startHostProcess 负责首次投递；
  // 之后每次 did-finish-load 都复用同一个 Host，运行中的会话不会因为 reload 消失
  //（ZCode `desktopWindowLifecycle` 的 reattach 分支同语义）。
  window.webContents.on("did-finish-load", () => {
    if (!hostHandle || window.isDestroyed()) return;
    void hostHandle.attachToWindow(window).catch((error: unknown) => {
      console.error("[vela-main] host reattach failed", error);
    });
  });

  window.on("closed", () => {
    mainWindow = null;
  });

  return window;
}

/**
 * 允许的应用内导航。
 *
 * 不能用 `url.startsWith(devUrl)`：`http://localhost:5173.evil.com`
 * 也会通过前缀检查。按 origin 精确比较，再要求 pathname 在 dev 根路径下。
 */
function isAllowedNavigation(url: string, devUrl: string | undefined): boolean {
  if (!devUrl) return url.startsWith("file://");
  try {
    const target = new URL(url);
    const dev = new URL(devUrl);
    return (
      target.origin === dev.origin && target.pathname.startsWith(dev.pathname)
    );
  } catch {
    return false;
  }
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
    // 窗口状态在创建前读取：恢复必须发生在 new BrowserWindow 之前。
    const persistedWindowState = await readPersistedWindowState(
      app.getPath("userData"),
    );
    mainWindow = createMainWindow(persistedWindowState);

    // Host 在窗口创建后启动：它需要把 MessagePort 投递进已存在的 webContents。
    //
    // 入口路径在这里解析而不是在 host-process 内部：后者会被 rollup 拆进
    // out/main/chunks/，基于 __dirname 拼出的路径会指向 chunks/host.js，
    // 而真实产物是 out/main/host.js。
    const { startHostProcess } = await import("./host-process.js");
    try {
      hostHandle = await startHostProcess(mainWindow, {
        hostEntryPath: join(app.getAppPath(), "out", "main", "host.js"),
        userDataDir: app.getPath("userData"),
        version: app.getVersion(),
      });
    } catch (error) {
      // 启动失败必须让用户看到明确原因，而不是停在一个"连接中"的窗口。
      dialog.showErrorBox(
        "Vela host failed to start",
        error instanceof Error ? error.message : String(error),
      );
      app.quit();
      return;
    }

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0)
        mainWindow = createMainWindow(persistedWindowState);
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}

/**
 * 平台能力 IPC。
 *
 * 目录选择与主题读取要求"用户主动触发"；窗控只作用于请求方窗口本身
 * （最小化/最大化/关闭），无法触达其他窗口或文件系统。
 * 刻意不暴露任意文件读写——那些必须经 Host 的权限裁决。
 */
function registerPlatformHandlers(): void {
  ipcMain.handle(PlatformChannels.PickDirectory, async () => {
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ["openDirectory", "createDirectory"],
      title: "Open project folder",
    });
    if (result.canceled) return null;
    return result.filePaths[0] ?? null;
  });

  ipcMain.handle(PlatformChannels.GetTheme, () =>
    nativeTheme.shouldUseDarkColors ? "dark" : "light",
  );

  ipcMain.on(PlatformChannels.WindowMinimize, (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize();
  });
  ipcMain.on(PlatformChannels.WindowToggleMaximize, (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) return;
    if (window.isMaximized()) window.unmaximize();
    else window.maximize();
  });
  ipcMain.on(PlatformChannels.WindowClose, (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close();
  });
  // 路径由 renderer 的 Host 服务产生（项目根 / 文件相对路径拼接），但主进程仍
  // 重新校验：只接受绝对路径，避免把相对路径按主进程 cwd 解析成意外位置。
  ipcMain.handle(
    PlatformChannels.ShowItemInFolder,
    (_event, target: unknown) => {
      if (typeof target !== "string" || !isAbsolute(target)) return;
      shell.showItemInFolder(target);
    },
  );

  ipcMain.handle(PlatformChannels.OpenPath, async (_event, target: unknown) => {
    if (
      typeof target !== "string" ||
      !isAbsolute(target) ||
      // 空字节可以截断系统调用的路径解析，任何入口都不接受。
      target.includes("\0")
    )
      return;
    // 照 ZCode openPathInDefaultApp：规范化 + realpath 后，命中本平台
    // 可执行类后缀的文件先弹确认框（shell.openPath 会直接执行它们）。
    let normalized = normalize(target);
    try {
      normalized = await realpath(normalized);
    } catch {
      // 路径不存在时仍按规范化后的原路径交给系统，让系统返回具体错误。
    }
    if (
      (await isExecutableFilePath(normalized)) &&
      !(await confirmExecutableOpen(normalized))
    )
      return;
    await shell.openPath(normalized);
  });

  ipcMain.handle(PlatformChannels.WindowGetState, (event) => ({
    maximized:
      BrowserWindow.fromWebContents(event.sender)?.isMaximized() ?? false,
  }));
}
