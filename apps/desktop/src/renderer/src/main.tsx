import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { VelaClient } from "@vela/client";
import { createMessagePortTransport } from "@vela/rpc";
import { App } from "@vela/ui";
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
    <BootScreen message="Starting Vela…" />
  </StrictMode>,
);

void boot();

async function boot(): Promise<void> {
  await applyTheme();

  let port: MessagePort;
  try {
    port = await waitForServicePort(10_000);
  } catch {
    root.render(
      <StrictMode>
        <BootScreen message="Could not connect to the Vela host process. Please restart the app." />
      </StrictMode>,
    );
    return;
  }

  const client = new VelaClient(createMessagePortTransport(port));
  window.velaClient = client;

  // Host 崩溃时让 UI 明确进入"断开"状态，而不是继续显示旧数据。
  window.velaHostEvents?.onExited(() => {
    root.render(
      <StrictMode>
        <BootScreen message="The agent host stopped unexpectedly. Please restart Vela." />
      </StrictMode>,
    );
  });

  root.render(
    <StrictMode>
      <App client={client} />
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
      // 主进程用 `webContents.postMessage('vela:service-port', null, [port2])` 投递，
      // port 出现在 event.ports 而不是 event.data 里。
      const port = event.ports[0];
      if (!port) return;
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      resolve(port);
    };

    window.addEventListener("message", onMessage);
  });
}

async function applyTheme(): Promise<void> {
  const theme = await window.vela?.getTheme().catch(() => undefined);
  const dark = theme ? theme === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.classList.toggle("dark", dark);
}

function BootScreen({ message }: { message: string }) {
  return (
    <div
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
