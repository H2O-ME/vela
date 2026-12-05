import { BrowserWindow, MessageChannelMain, utilityProcess } from "electron";
import { pickChildProcessEnv } from "@vela/shared";
import type { PendingApprovalRef } from "@vela/shared";
import { PlatformChannels } from "@vela/shared/channels";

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
  /**
   * 为新加载的 renderer 重新牵一条 MessagePort（Host 仍存活时）。
   *
   * renderer reload 会丢掉旧端口，Host 进程本身不该重启——那会杀掉正在跑的
   * 会话。主进程在 did-finish-load 时调用它，等价于 ZCode 的 reattach 分支。
   */
  attachToWindow(window: BrowserWindow): void;
  dispose(): Promise<void>;
}

/** 为数据库迁移保留启动时间。MCP 在 Host 就绪后可继续后台连接。 */
const HOST_READY_TIMEOUT_MS = 30_000;

/**
 * 服务端口投递通道，与 preload/renderer 共用 shared 里的常量。
 */
const SERVICE_PORT_CHANNEL = PlatformChannels.ServicePort;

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
  isTrustedPage(url: string): boolean;
  onApproval(target: PendingApprovalRef): void;
  onExit(code: number): void;
}

export async function startHostProcess(
  options: HostProcessOptions,
): Promise<HostProcessHandle> {
  const child = utilityProcess.fork(options.hostEntryPath, [], {
    serviceName: "vela-host",
    stdio: "pipe",
    env: {
      // Host 只继承白名单环境。全量继承会把开发变量、CI 令牌、
      // 用户 shell 里的私有变量带进子进程，再经 MCP / bash 泄露给外部命令。
      ...pickChildProcessEnv(process.env),
      VELA_USER_DATA: options.userDataDir,
      VELA_VERSION: options.version,
      VELA_PLATFORM: process.platform,
    },
  });

  // utilityProcess 的日志不会自动出现在终端，转接到主进程 stderr 便于开发排查。
  child.stdout?.on("data", (data: Buffer) => process.stdout.write("[host] " + data.toString()));
  child.stderr?.on("data", (data: Buffer) => process.stderr.write("[host] " + data.toString()));
  child.on("message", (message) => {
    if (message?.type === "approval-requested" && typeof message.sessionId === "string" &&
        typeof message.interactionId === "string") {
      options.onApproval({ sessionId: message.sessionId, interactionId: message.interactionId });
    }
  });

  await new Promise<void>((resolve, reject) => {
    const onSpawn = () => {
      child.off("exit", onEarlyExit);
      resolve();
    };
    const onEarlyExit = (code: number) => {
      reject(new Error("后台服务在启动时退出，退出码为 " + String(code)));
    };
    child.once("spawn", onSpawn);
    child.once("exit", onEarlyExit);
  });

  // 建一条直连 renderer 与 Host 的通道。
  // 主进程不保留 port1：一旦保留就意味着主进程也能读写业务消息，
  // 那会破坏"业务状态只在 Host 内"这条边界。
  const { port1, port2 } = new MessageChannelMain();
  try {
    await waitForHostReady(child, port1);
  } catch (error) {
    port2.close();
    child.kill();
    throw error;
  }
  let initialPort: Electron.MessagePortMain | null = port2;
  let disposed = false;
  let shutdown: Promise<void> | undefined;

  const handle: HostProcessHandle = {
    child,
    attachToWindow: (target) => {
      if (disposed || target.isDestroyed()) return;
      const contents = target.webContents;
      const frame = contents.mainFrame;
      if (!options.isTrustedPage(frame.url)) return;
      let port = initialPort;
      if (!port) {
        const channel = new MessageChannelMain();
        child.postMessage({ type: "attach-port" }, [channel.port1]);
        port = channel.port2;
      }
      initialPort = null;
      frame.postMessage(SERVICE_PORT_CHANNEL, SERVICE_PORT_CHANNEL, [port]);
    },
    dispose: () => {
      if (shutdown) return shutdown;
      if (disposed) return Promise.resolve();
      disposed = true;
      initialPort?.close();
      initialPort = null;
      shutdown = new Promise<void>((resolve) => {
        const fallback = setTimeout(() => {
          child.kill();
          resolve();
        }, 5_000);
        child.once("exit", () => {
          clearTimeout(fallback);
          resolve();
        });
        child.postMessage({ type: "shutdown" });
      });
      return shutdown;
    },
  };

  child.on("exit", (code) => {
    if (disposed) return;
    disposed = true;
    initialPort?.close();
    options.onExit(code);
  });
  return handle;
}

/**
 * 等待 Host 的 `host-ready` 消息。
 *
 * 超时或 Host 提前退出都必须让启动失败可见：否则窗口会一直停在 BootScreen。
 */
function waitForHostReady(child: Electron.UtilityProcess, port: Electron.MessagePortMain): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const cleanup = (): void => {
      clearTimeout(timer);
      child.off("message", onMessage);
      child.off("exit", onExit);
    };
    const onMessage = (message: unknown): void => {
      if ((message as { type?: string } | undefined)?.type !== "host-ready") return;
      cleanup();
      resolve();
    };
    const onExit = (code: number): void => {
      cleanup();
      reject(new Error("后台服务未完成初始化就已退出，退出码为 " + String(code)));
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("等待后台服务启动超时（" + String(HOST_READY_TIMEOUT_MS / 1000) + " 秒）。请重新打开 Vela。"));
    }, HOST_READY_TIMEOUT_MS);

    child.on("message", onMessage);
    child.once("exit", onExit);
    try {
      child.postMessage({ type: "attach-port" }, [port]);
    } catch (error) {
      cleanup();
      port.close();
      reject(error);
    }
  });
}
