import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeTheme,
  Notification,
  screen,
  shell,
} from "electron";
import { dirname, isAbsolute, join, normalize } from "node:path";
import { realpath } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import type { HostProcessHandle } from "./host-process.js";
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
import { registerApprovalNotifications } from "./approval-notifications.js";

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
let hostHandle: HostProcessHandle | null = null;
let windowAwaitingHostPort: BrowserWindow | null = null;
let hostExitCode: number | null = null;

function deliverHostPort(): void {
  if (!windowAwaitingHostPort || (!hostHandle && hostExitCode === null)) return;
  const target = windowAwaitingHostPort;
  windowAwaitingHostPort = null;
  if (hostHandle) hostHandle.attachToWindow(target);
  else if (!target.isDestroyed()) target.webContents.send(PlatformChannels.HostExited, { code: hostExitCode });
}
let startingHost: Promise<HostProcessHandle> | null = null;
const devUrl = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined;
const rendererFile = join(app.getAppPath(), "out", "renderer", "index.html");
const rendererEntry = new URL(devUrl || pathToFileURL(rendererFile).href);
/** 窗口/任务栏图标：Windows 用多尺寸 ico（PNG 在任务栏偶发不刷新），其余平台用 512 PNG。 */
const appIconPath = join(
  app.getAppPath(),
  "build",
  process.platform === "win32" ? "icon.ico" : "icon.png",
);

function isTrustedPage(url: string): boolean {
  try {
    const page = new URL(url);
    page.hash = "";
    page.search = "";
    return page.href === rendererEntry.href;
  } catch {
    return false;
  }
}

function trustedSender(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean {
  const contents = mainWindow?.webContents;
  return !!contents && !contents.isDestroyed() && event.sender === contents &&
    event.senderFrame === contents.mainFrame && isTrustedPage(contents.mainFrame.url);
}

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
    // 应用图标（透明底 Vela 帆船）：dev 与打包后的窗口/任务栏都不再退回 Electron 默认图标。
    icon: appIconPath,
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
    if (isTrustedPage(url)) return;
    event.preventDefault();
    // 只把 http(s) 交给系统浏览器；file: / 自定义 scheme 一律丢弃。
    if (url.startsWith("https://") || url.startsWith("http://"))
      void shell.openExternal(url);
  });

  window.webContents.on("will-redirect", (event, url) => {
    if (!isTrustedPage(url)) event.preventDefault();
  });
  // 主文档和 Host 可以以任意顺序就绪。仅在当前文档加载完成后投递一次端口。
  window.webContents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument && windowAwaitingHostPort === window) {
      windowAwaitingHostPort = null;
    }
  });
  window.webContents.on("did-finish-load", () => {
    windowAwaitingHostPort = window;
    deliverHostPort();
  });
  if (devUrl) void window.loadURL(devUrl);
  else void window.loadFile(rendererFile);

  window.on("closed", () => {
    if (windowAwaitingHostPort === window) windowAwaitingHostPort = null;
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
    if (process.platform === "win32") {
      // Keep installed and developer shortcuts separate, and retain the activator across restarts.
      const appUserModelId = app.isPackaged ? "dev.vela.agent" : "dev.vela.agent.development";
      const toastActivatorClsid = app.isPackaged
        ? "{44BB3CC6-8ACB-4F96-A539-A729A5BEE16C}"
        : "{D7A84549-80E1-47BF-BDDC-5379D831270A}";
      app.setAppUserModelId(appUserModelId);
      app.setToastActivatorCLSID(toastActivatorClsid);
      if (!app.isPackaged) {
        // Electron 45 会为未打包应用的 toast 激活自动写 Start Menu\Programs\Electron.lnk，
        // 但该快捷方式不带 icon，Windows 任务栏按 AUMID 找到它后显示 electron.exe 的默认图标。
        // 先按 Electron 的校验字段（target/cwd/AUMID/CLSID）写好同一快捷方式并补上 Vela 图标；
        // Electron 随后校验通过就不会覆盖它，任务栏与通知共用这个带图标的快捷方式。
        const shortcutPath = join(
          app.getPath("appData"),
          "Microsoft",
          "Windows",
          "Start Menu",
          "Programs",
          "Electron.lnk",
        );
        const written = shell.writeShortcutLink(shortcutPath, "replace", {
          target: process.execPath,
          args: "",
          cwd: dirname(process.execPath),
          description: "Electron",
          icon: appIconPath,
          iconIndex: 0,
          appUserModelId,
          toastActivatorClsid,
        });
        if (!written) console.warn("[vela-main] failed to write dev Windows shortcut", shortcutPath);
      }
    }
    registerPlatformHandlers();
    const onApproval = registerApprovalNotifications({ app, ipcMain, Notification }, () => mainWindow, trustedSender, isTrustedPage);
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
      startingHost = startHostProcess({
        hostEntryPath: join(app.getAppPath(), "out", "main", "host.js"),
        userDataDir: app.getPath("userData"),
        version: app.getVersion(),
        isTrustedPage,
        onApproval,
        onExit: (code) => {
          hostHandle = null;
          hostExitCode = code;
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send(PlatformChannels.HostExited, { code });
          }
        },
      });
      hostHandle = await startingHost;
      startingHost = null;
      deliverHostPort();
    } catch (error) {
      startingHost = null;
      // 启动失败必须让用户看到明确原因，而不是停在一个"连接中"的窗口。
      dialog.showErrorBox(
        "Vela 后台服务启动失败",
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
  let quitting = false;
  app.on("before-quit", (event) => {
    if (!hostHandle && !startingHost) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    void (async () => {
      try {
        const host = hostHandle ?? await startingHost;
        await host?.dispose();
      } catch (error) {
        console.error("[vela-main] host shutdown failed", error);
      } finally {
        hostHandle = null;
        startingHost = null;
        app.quit();
      }
    })();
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
  ipcMain.handle(PlatformChannels.PickDirectory, async (event) => {
    if (!mainWindow || !trustedSender(event)) return null;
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
    if (!trustedSender(event)) return;
    BrowserWindow.fromWebContents(event.sender)?.minimize();
  });
  ipcMain.on(PlatformChannels.WindowToggleMaximize, (event) => {
    if (!trustedSender(event)) return;
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) return;
    if (window.isMaximized()) window.unmaximize();
    else window.maximize();
  });
  ipcMain.on(PlatformChannels.WindowClose, (event) => {
    if (!trustedSender(event)) return;
    BrowserWindow.fromWebContents(event.sender)?.close();
  });
  // 路径由 renderer 的 Host 服务产生（项目根 / 文件相对路径拼接），但主进程仍
  // 重新校验：只接受绝对路径，避免把相对路径按主进程 cwd 解析成意外位置。
  ipcMain.handle(
    PlatformChannels.ShowItemInFolder,
    (event, target: unknown) => {
      if (!trustedSender(event) || typeof target !== "string" || !isAbsolute(target)) return;
      shell.showItemInFolder(target);
    },
  );

  ipcMain.handle(PlatformChannels.OpenPath, async (event, target: unknown) => {
    if (
      !trustedSender(event) || typeof target !== "string" ||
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
      isExecutableFilePath(target, normalized) &&
      !(await confirmExecutableOpen(normalized))
    )
      return;
    const openError = await shell.openPath(normalized);
    if (openError) throw new Error(openError);
  });

  ipcMain.handle(PlatformChannels.WindowGetState, (event) => ({
    maximized:
      BrowserWindow.fromWebContents(event.sender)?.isMaximized() ?? false,
  }));
}
