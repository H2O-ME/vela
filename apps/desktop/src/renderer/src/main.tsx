import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { VelaClient } from "@vela/client";
import { createMessagePortTransport } from "@vela/rpc";
import { PlatformChannels } from "@vela/shared/channels";
import {
  App,
  AppErrorBoundary,
  applyThemePreference,
  applyUiFontSizePx,
  readThemePreference,
  readUiFontSizePx,
  watchSystemTheme,
} from "@vela/ui";
import "@vela/ui/styles.css";

/**
 * Renderer 入口。
 *
 * 启动顺序是被刻意设计的：
 * 1. 先应用主题（避免白闪）。
 * 2. 等待主进程投递 MessagePort。
 * 3. 用该 port 建立 RPC 连接，再挂载 UI。
 *
 * 等待 port 而不是"边渲染边连"的原因：UI 首屏就要拉项目列表，
 * 如果连接尚未建立，用户会看到一个错误的空状态，然后数据突然出现。
 */

const container = document.getElementById("root");
if (!container) throw new Error("Root container missing");

const root = createRoot(container);
root.render(
  <StrictMode>
    <BootScreen message="正在启动 Vela…" />
  </StrictMode>,
);

void boot();

async function boot(): Promise<void> {
  // 平台标记必须在首帧前落到 <html>：工作区面板圆角/外沿留白按平台切换
  // （Windows 6px，macOS/Linux 12px），晚一帧会出现圆角跳变。
  const platform = window.vela?.platform ?? "web";
  document.documentElement.classList.add(
    `platform-${platform}`,
    "platform-desktop",
  );

  // 主题偏好由用户在设置页选择（system/light/dark），存储于 renderer 本地。
  applyThemePreference(readThemePreference());
  watchSystemTheme();
  // 界面字号同样在首帧前应用：晚一帧会让整页从 14px 跳到偏好值。
  applyUiFontSizePx(readUiFontSizePx());

  let hostExited = false;
  window.velaHostEvents?.onExited(() => {
    hostExited = true;
    root.render(<BootScreen message="Agent 后台进程意外退出，请重启 Vela。" />);
  });
  let port: MessagePort;
  try {
    // Host 要完成 DB 迁移与 MCP 连接才投递端口；30s 与主进程的 ready 超时一致。
    port = await waitForServicePort(30_000);
  } catch {
    if (hostExited) return;
    root.render(
      <StrictMode>
        <BootScreen message="无法连接 Vela 后台进程，请重启应用。" />
      </StrictMode>,
    );
    return;
  }

  if (hostExited) { port.close(); return; }
  const client = new VelaClient(createMessagePortTransport(port));
  window.velaClient = client;

  root.render(
    <StrictMode>
      {/* 根级错误边界（照 ZCode AppErrorBoundary）：页面组件在 render 期抛错
          不能把整棵树卸载成白屏。reload 会触发主进程 did-finish-load 的
          reattach，同一个 Host 与数据都还在。 */}
      <AppErrorBoundary>
        <App client={client} />
      </AppErrorBoundary>
    </StrictMode>,
  );
}

/**
 * 等待主进程投递 MessagePort。
 *
 * 主进程在 Host 就绪后才 postMessage，因此这里必须能等待；
 * 用一次性监听而不是轮询，避免时序抖动导致重复绑定。
 */
function waitForServicePort(timeoutMs: number): Promise<MessagePort> {
  return new Promise<MessagePort>((resolve, reject) => {
    const timer = setTimeout(() => {
      window.removeEventListener("message", onMessage);
      reject(new Error("Timed out waiting for service port"));
    }, timeoutMs);

    const onMessage = (event: MessageEvent): void => {
      // 只接受**本窗口**投递、且带约定标记的消息。
      // 之前接受任意 message 事件里的第一个 port：任意 frame / opener
      // 都能抢先投递自己的端口，冒充 Host 回应所有 RPC。
      if (event.source !== window) return;
      if (event.data !== PlatformChannels.ServicePort) return;
      const port = event.ports[0];
      if (!port) return;
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      resolve(port);
    };

    window.addEventListener("message", onMessage);
    // 通知 preload 监听已就绪：端口可能早已到达并被 preload 缓冲，
    // 不发这个信号就只能等 30s 超时。
    window.postMessage(PlatformChannels.ServicePortReady, "*");
  });
}

function BootScreen({ message }: { message: string }) {
  return (
    <div
      className="vela-boot-fade"
      style={{
        display: "flex",
        height: "100%",
        alignItems: "center",
        justifyContent: "center",
        color: "var(--color-foreground-muted)",
        fontSize: "var(--text-ui-base)",
        fontFamily: "var(--font-sans)",
      }}
    >
      {message}
    </div>
  );
}
