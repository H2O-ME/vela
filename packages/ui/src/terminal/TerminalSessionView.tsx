import { useEffect, useRef } from "react";
import { Terminal as XTerm, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { useVelaServices } from "../store/StoreProvider.js";
import { t } from "../i18n/messages.js";

/**
 * 单个终端会话（照 ZCode `terminal/TerminalSession.tsx` 的核心生命周期，
 * 从原 TerminalPane.tsx 拆出以支持多 tab）。
 *
 * 1. 先在可见容器里 `fit()`，拿到真实 cols/rows，再启动 PTY——
 *    否则 shell 会按默认列数输出启动信息，随后 resize 时整屏重排。
 * 2. 输出走服务端 `Event`（`onDynamicTerminalData`），输入走 `write`。
 *    PTY 由本组件创建并持有：卸载（tab 关闭 / 面板卸载）时 dispose。
 * 3. create 返回的 shell 路径经 formatShellLabel 上报，供 tab 行显示。
 * 4. PTY exit 上报 onExit（主面板据此删 tab）；未传 onExit 的调用方
 *    保留退出提示（ZCode side pane 同语义）。
 *
 * 暂未搬 ZCode 的 IME 合成/剪贴板/链接点击等边缘处理；这些依赖
 * Vela 还没有的浏览器打开与剪贴板基础设施，属独立议题。
 */

const TERMINAL_FONT_FAMILY =
  "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace";

/** shell 路径 → tab 标签（照 ZCode formatShellLabel 逐字移植）。 */
function formatShellLabel(shell: string | null): string | null {
  if (!shell) {
    return null;
  }

  const shellParts = shell.split(/[\\/]/);
  const lastPart = shellParts[shellParts.length - 1];
  const name = lastPart?.replace(/\.exe$/i, "").toLowerCase();
  if (!name) {
    return shell;
  }
  if (name === "powershell" || name === "pwsh") {
    return "PowerShell";
  }
  return name;
}

export function TerminalSessionView({
  sessionId,
  rootPath,
  isVisible,
  onShellLabelChange,
  onExit,
}: {
  sessionId: string;
  rootPath: string;
  isVisible: boolean;
  onShellLabelChange: (sessionId: string, shellLabel: string | null) => void;
  onExit?: (sessionId: string, exitCode: number) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const services = useVelaServices();
  // 回调经 ref 透传：xterm 生命周期长于渲染帧，不能让 effect 因回调身份重启。
  const shellLabelRef = useRef(onShellLabelChange);
  const exitRef = useRef(onExit);
  shellLabelRef.current = onShellLabelChange;
  exitRef.current = onExit;

  // 会话可见时聚焦（ZCode TerminalSession 同语义：切 tab 回到输入焦点）。
  useEffect(() => {
    if (!isVisible) return;
    const element = containerRef.current;
    const textarea = element?.querySelector("textarea");
    textarea?.focus();
  }, [isVisible]);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;

    let disposed = false;
    let terminalId: string | null = null;
    const disposables: Array<{ dispose(): void }> = [];

    const term = new XTerm({
      fontSize: 13,
      fontFamily: TERMINAL_FONT_FAMILY,
      cursorBlink: true,
      theme: readTerminalTheme(),
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(element);

    // 初次 fit：容器此时已有布局尺寸，用真实 cols/rows 创建 PTY。
    try {
      fitAddon.fit();
    } catch {
      // 容器尚未布局（例如面板刚展开）：保留 xterm 默认尺寸，ResizeObserver 会补一次。
    }

    // 主题切换实时生效（xterm 不会读 CSS 变量）。
    const themeObserver = new MutationObserver(() => {
      term.options.theme = readTerminalTheme();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });

    void (async () => {
      try {
        const created = await services.terminalService.create({
          rootPath,
          cols: term.cols,
          rows: term.rows,
        });
        if (disposed) {
          // 竞态：创建返回前组件已卸载，必须回收刚拉起的 PTY。
          void services.terminalService
            .dispose({ terminalId: created.terminalId })
            .catch(() => {});
          return;
        }
        terminalId = created.terminalId;
        shellLabelRef.current(
          sessionId,
          formatShellLabel(created.shell ?? null),
        );

        disposables.push(
          services.terminalService.onDynamicTerminalData({ terminalId })(
            (event) => {
              term.write(event.data);
            },
          ),
        );
        disposables.push(
          services.terminalService.onDynamicTerminalExit({ terminalId })(
            (event) => {
              const exitCode = event.exitCode;
              if (exitRef.current) {
                // 主面板语义：exit 即删 tab（ZCode Terminal onExit 同职责），
                // 不再写退出提示——组件马上卸载。
                exitRef.current(sessionId, exitCode ?? -1);
                return;
              }
              const code =
                exitCode === null ? "" : " (" + String(exitCode) + ")";
              term.write("\r\n" + t("vela.terminal.exited", { code }) + "\r\n");
            },
          ),
        );
        disposables.push(
          term.onData((data) => {
            if (!terminalId) return;
            void services.terminalService
              .write({ terminalId, data })
              .catch(() => undefined);
          }),
        );

        if (!disposed) {
          term.focus();
        }
      } catch (error) {
        if (!disposed) {
          const message =
            error instanceof Error ? error.message : String(error);
          term.write(
            "\r\n" + t("vela.terminal.startFailed", { message }) + "\r\n",
          );
        }
      }
    })();

    let lastCols = term.cols;
    let lastRows = term.rows;
    let resizeRaf = 0;
    let resizeTimer: number | null = null;
    let resizeInFlight = false;
    let pendingSize: { cols: number; rows: number } | null = null;

    // 窗口/面板连续缩放时，xterm fit 是同步布局，PTY resize 是跨进程请求。
    // 照 ZCode TerminalSession：RAF 合并帧，拖拽期间按 150ms 节流，尾帧补齐最终尺寸。
    const flushResize = () => {
      const size = pendingSize;
      pendingSize = null;
      if (!terminalId || !size || resizeInFlight) return;
      resizeInFlight = true;
      void services.terminalService
        .resize({ terminalId, cols: size.cols, rows: size.rows })
        .catch(() => undefined)
        .finally(() => {
          resizeInFlight = false;
          if (pendingSize) flushResize();
        });
    };
    const fitAndQueue = () => {
      if (disposed || element.clientWidth === 0 || element.clientHeight === 0)
        return;
      try {
        fitAddon.fit();
      } catch {
        return;
      }
      if (term.cols === lastCols && term.rows === lastRows) return;
      lastCols = term.cols;
      lastRows = term.rows;
      pendingSize = { cols: term.cols, rows: term.rows };
      flushResize();
    };
    const requestFit = () => {
      if (resizeRaf) return;
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = 0;
        fitAndQueue();
      });
    };
    // 连续拖拽窗口时按 ~10fps 预览，停手后最后一帧补齐最终尺寸。
    let lastFitAt = 0;
    const scheduleFit = () => {
      if (resizeTimer !== null) return;
      const wait = Math.max(0, 100 - (performance.now() - lastFitAt));
      resizeTimer = window.setTimeout(() => {
        resizeTimer = null;
        lastFitAt = performance.now();
        requestFit();
      }, wait);
    };
    const resizeObserver = new ResizeObserver(scheduleFit);
    resizeObserver.observe(element);

    return () => {
      disposed = true;
      themeObserver.disconnect();
      resizeObserver.disconnect();
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      for (const disposable of disposables) disposable.dispose();
      if (terminalId) {
        void services.terminalService
          .dispose({ terminalId })
          .catch(() => undefined);
      }
      term.dispose();
    };
  }, [services, rootPath, sessionId]);

  return (
    // host 类名照 ZCode TerminalSession：styles.css 用它隐藏 xterm 自带
    // viewport 滚动条（滚动交给 xterm 内部，避免双滚动条噪音）。
    <div
      ref={containerRef}
      className="terminal-xterm-shell h-full min-h-0 w-full overflow-hidden"
    />
  );
}

/** 终端颜色直接读取当前主题的 token，浅色和深色共用同一套读取逻辑。 */
function readTerminalTheme(): ITheme {
  const style = getComputedStyle(document.documentElement);
  const read = (name: string, fallback: string): string => {
    const value = style.getPropertyValue(name).trim();
    return value || fallback;
  };

  return {
    background: read("--color-terminal-background", "#f8f8f8"),
    foreground: read("--color-terminal-foreground", "#171717"),
    cursor: read("--color-terminal-cursor", "#0d0d0d"),
    cursorAccent: read("--color-terminal-background", "#f8f8f8"),
    selectionBackground: read("--color-terminal-selection", "rgba(11, 127, 255, 0.22)"),
    selectionForeground: read("--color-terminal-foreground", "#171717"),
    selectionInactiveBackground: read("--color-terminal-selection", "rgba(11, 127, 255, 0.12)"),
    black: read("--color-terminal-black", "#5c5c5c"),
    red: read("--color-terminal-red", "#e03131"),
    green: read("--color-terminal-green", "#1e8a3e"),
    yellow: read("--color-terminal-yellow", "#e07b00"),
    blue: read("--color-terminal-blue", "#0b7fff"),
    magenta: read("--color-terminal-magenta", "#9e77ed"),
    cyan: read("--color-terminal-cyan", "#0aa7a7"),
    white: read("--color-terminal-white", "#adadad"),
    brightBlack: read("--color-terminal-bright-black", "#888888"),
    brightRed: read("--color-terminal-bright-red", "#e03131"),
    brightGreen: read("--color-terminal-bright-green", "#1e8a3e"),
    brightYellow: read("--color-terminal-bright-yellow", "#e07b00"),
    brightBlue: read("--color-terminal-bright-blue", "#0066dd"),
    brightMagenta: read("--color-terminal-bright-magenta", "#9e77ed"),
    brightCyan: read("--color-terminal-bright-cyan", "#0aa7a7"),
    brightWhite: read("--color-terminal-bright-white", "#0d0d0d"),
  };
}
