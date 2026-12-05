import { createMessagePortTransport, type MessagePortLike } from "@vela/rpc";
import { createHost } from "@vela/services/node";
import type { VelaHost } from "@vela/services/node";
import type { IDisposable } from "@vela/rpc";

/**
 * Host 进程入口（utilityProcess）。
 *
 * 这里是 Node 侧能力的汇聚点：SQLite、PTY 与 Agent 运行时都在此进程内。
 * 它与 renderer 之间只有一条 MessagePort，所有能力都以 JSON-RPC 方法暴露。
 *
 * 为什么不用 app.whenReady 等 Electron API：utilityProcess 里没有完整的
 * Electron app 生命周期，必须只依赖 Node 与 parentPort。
 */

let host: VelaHost | null = null;
let closing = false;
let approvalSubscription: IDisposable | undefined;

process.parentPort.on("message", (event) => {
  const message = event.data as { type?: string } | undefined;
  if (closing) return;
  if (message?.type === "shutdown") {
    closing = true;
    void stopHost();
    return;
  }
  if (message?.type !== "attach-port") return;

  const [port] = event.ports;
  if (!port) {
    console.error("[vela-host] attach-port received without a MessagePort");
    return;
  }

  if (host) {
    // renderer reload / macOS 重开窗口：Host 仍活着，重新 attach 一条新连接。
    // 旧连接在 peer 关闭时自动释放订阅，运行中的会话与队列不受影响
    //（ZCode `dom-ready` 的 reattach 分支同语义）。
    host.attachTransport(createMessagePortTransport(port));
    return;
  }

  void bootstrap(port);
});

async function bootstrap(port: MessagePortLike): Promise<void> {
  const userDataDir = process.env.VELA_USER_DATA;
  if (!userDataDir) {
    console.error("[vela-host] VELA_USER_DATA is not set");
    process.exit(1);
  }

  try {
    host = await createHost(createMessagePortTransport(port), {
      userDataDir,
      version: process.env.VELA_VERSION ?? "0.0.0",
      platform: process.env.VELA_PLATFORM ?? process.platform,
    });
    // 打出已注册的频道名：这是"服务确实暴露到了 RPC 层"的唯一启动期证据。
    // 只打数量会让"注册了 8 个但全是错的频道名"这种问题继续隐身。
    console.log("[vela-host] ready; channels:", host.collection.channelNames().join(","));
    // 通知主进程：可以把这个端口交给 renderer 了。
    // 之前主进程 spawn 后立刻投递端口，renderer 的首个 RPC 可能在
    // `createHost` 完成之前到达，撞上"未知频道"超时。
    if (process.platform === "win32") {
      approvalSubscription = host.services.agentService.onDynamicApprovalInbox({})((snapshot) => {
        if (snapshot.added) process.parentPort.postMessage({ type: "approval-requested", ...snapshot.added });
      });
    }
    process.parentPort.postMessage({ type: "host-ready" });
  } catch (error) {
    // 启动失败必须让进程退出并让主进程感知：否则窗口会一直停在"连接中"。
    console.error("[vela-host] startup failed", error);
    process.exit(1);
  }
}

process.on("uncaughtException", (error) => {
  // 未捕获异常后进程状态不可信：继续运行会以"半死"状态响应请求，
  // 用户看到的是随机失败而不是明确崩溃。照 ZCode：记录后立即退出，
  // 由主进程感知并提示重启。
  console.error("[vela-host] uncaught exception", error);
  process.exit(1);
});

process.on("unhandledRejection", (reason) => {
  console.error("[vela-host] unhandled rejection", reason);
  process.exit(1);
});

async function stopHost(): Promise<void> {
  try {
    approvalSubscription?.dispose();
    await host?.dispose();
    process.exit(0);
  } catch (error) {
    console.error("[vela-host] shutdown failed", error);
    process.exit(1);
  }
}
