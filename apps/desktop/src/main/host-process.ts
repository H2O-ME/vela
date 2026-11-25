import { BrowserWindow, MessageChannelMain, utilityProcess } from "electron";

/**
 * Host 进程管理。
 *
 * 生命周期：随主窗口启动，随应用退出；崩溃时向用户明确报错而不是静默重试。
 *
 * 通信拓扑（与 ZCode 的 Window Host 一致）：
 *
 *   renderer  ──MessagePort──▶  Host(utilityProcess)
 *                                      │
 *                                      ├─ SQLite (node:sqlite)
 *                                      ├─ PTY    (@lydell/node-pty)
 *                                      └─ Provider (AI SDK)
 *
 * 主进程只在启动时"牵一次线"，之后不参与任何业务消息转发。
 * 这样即使主进程繁忙，Agent 流式输出也不会被拖慢。
 */

export interface HostProcessHandle {
  child: Electron.UtilityProcess;
  dispose(): void;
}

let activeHost: HostProcessHandle | null = null;

export interface HostProcessOptions {
  /**
   * Host 产物的绝对路径，由调用方（main/index.ts）解析。
   *
   * 为什么不让本模块自己算：本模块会被 rollup 拆进 out/main/chunks/，
   * 任何基于 __dirname 的相对路径都会解析到 chunks/ 下，
   * 而 Host 产物在 out/main/host.js，表现为启动即 ERR_MODULE_NOT_FOUND。
   * 由入口模块统一解析路径，本模块只接收结果。
   */
  hostEntryPath: string;
  userDataDir: string;
  version: string;
}

export async function startHostProcess(
  window: BrowserWindow,
  options: HostProcessOptions,
): Promise<HostProcessHandle> {
  const child = utilityProcess.fork(options.hostEntryPath, [], {
    serviceName: "vela-host",
    stdio: "pipe",
    env: {
      ...process.env,
      VELA_USER_DATA: options.userDataDir,
      VELA_VERSION: options.version,
      VELA_PLATFORM: process.platform,
    },
  });

  // utilityProcess 的日志不会自动出现在终端，转接到主进程 stderr 便于开发排查。
  child.stdout?.on("data", (data: Buffer) => process.stdout.write("[host] " + data.toString()));
  child.stderr?.on("data", (data: Buffer) => process.stderr.write("[host] " + data.toString()));

  await new Promise<void>((resolve, reject) => {
    const onSpawn = () => {
      child.off("exit", onEarlyExit);
      resolve();
    };
    const onEarlyExit = (code: number) => {
      reject(new Error("Host process exited during startup with code " + String(code)));
    };
    child.once("spawn", onSpawn);
    child.once("exit", onEarlyExit);
  });

  // 建一条直连 renderer 与 Host 的通道。
  // 主进程不保留 port1：一旦保留就意味着主进程也能读写业务消息，
  // 那会破坏"业务状态只在 Host 内"这条边界。
  const { port1, port2 } = new MessageChannelMain();
  child.postMessage({ type: "attach-port" }, [port1]);
  window.webContents.postMessage("vela:service-port", null, [port2]);

  const handle: HostProcessHandle = {
    child,
    dispose: () => {
      try {
        child.kill();
      } catch {
        // 进程可能已退出。
      }
      activeHost = null;
    },
  };

  child.on("exit", (code) => {
    if (activeHost !== handle) return;
    activeHost = null;
    // 崩溃必须让用户可见；静默重启会让"数据没保存"这件事被掩盖。
    if (code !== 0 && !window.isDestroyed()) {
      window.webContents.send("vela:host-exited", { code });
    }
  });

  activeHost = handle;
  return handle;
}

export function disposeHostProcess(): void {
  activeHost?.dispose();
}
