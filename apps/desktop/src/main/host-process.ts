import { BrowserWindow, MessageChannelMain, utilityProcess } from "electron";
import { pickChildProcessEnv } from "@vela/shared";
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
  attachToWindow(window: BrowserWindow): Promise<void>;
  dispose(): void;
}

/** Host 初始化（DB 迁移 + MCP 连接）可能超过 10s；给足时间再由主进程报错。 */
const HOST_READY_TIMEOUT_MS = 30_000;

/**
 * 服务端口投递通道，与 preload/renderer 共用 shared 里的常量。
 */
const SERVICE_PORT_CHANNEL = PlatformChannels.ServicePort;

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

  // 等 Host 完成 createHost 再交付 port2：
  // 之前 spawn 后立即交付，renderer 的首个 RPC 可能早于频道注册，
  // 落进"未知频道"挂起路径（最终超时），表现为启动偶发失败。
  await waitForHostReady(child);

  // 发送带标记的消息：renderer 只接受本窗口、本标记的端口，
  // 防止其他 frame / opener 用任意消息抢占服务端口。
  window.webContents.postMessage(SERVICE_PORT_CHANNEL, SERVICE_PORT_CHANNEL, [port2]);

  const handle: HostProcessHandle = {
    child,
    attachToWindow: async (target) => {
      const { port1, port2 } = new MessageChannelMain();
      child.postMessage({ type: "attach-port" }, [port1]);
      target.webContents.postMessage(SERVICE_PORT_CHANNEL, SERVICE_PORT_CHANNEL, [port2]);
    },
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
      window.webContents.send(PlatformChannels.HostExited, { code });
    }
  });

  activeHost = handle;
  return handle;
}

export function disposeHostProcess(): void {
  activeHost?.dispose();
}

/**
 * 等待 Host 的 `host-ready` 消息。
 *
 * 超时或 Host 提前退出都必须让启动失败可见：否则窗口会一直停在 BootScreen。
 */
function waitForHostReady(child: Electron.UtilityProcess): Promise<void> {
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
      reject(new Error("Host process exited before it became ready (code " + String(code) + ")"));
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("Host process did not become ready within " + String(HOST_READY_TIMEOUT_MS) + "ms"));
    }, HOST_READY_TIMEOUT_MS);

    child.on("message", onMessage);
    child.once("exit", onExit);
  });
}
