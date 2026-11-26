import { useEffect, useRef } from "react";
import { Terminal as XTerm, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { useVelaServices } from "../store/StoreProvider.js";
import { t } from "../i18n/messages.js";

/**
 * 底部终端面板。
 *
 * 生命周期照 ZCode `terminal/TerminalSession.tsx` 的核心部分：
 * 1. 先在可见容器里 `fit()`，拿到真实 cols/rows，再启动 PTY——
 *    否则 shell 会按默认列数输出启动信息，随后 resize 时整屏重排。
 * 2. 输出走服务端 `Event`（`onDynamicTerminalData`），输入走 `write`。
 *    不共享 Agent bash 工具的输出：那条路径会回灌模型，终端里的内容不会。
 * 3. 卸载时先退订、再 dispose PTY、最后 dispose xterm。
 *
 * 暂未搬 ZCode 的 IME/剪贴板/链接点击等边缘处理；这些是独立议题，
 * 先把"真实 PTY + 可滚动输出 + 自适应尺寸"跑通。
 */

const TERMINAL_FONT_FAMILY =
  "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace";

export function TerminalPane({ rootPath }: { rootPath: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const services = useVelaServices();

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
          void services.terminalService.dispose({ terminalId: created.terminalId }).catch(() => {});
          return;
        }
        terminalId = created.terminalId;

        disposables.push(
          services.terminalService.onDynamicTerminalData({ terminalId })((event) => {
            term.write(event.data);
          }),
        );
        disposables.push(
          services.terminalService.onDynamicTerminalExit({ terminalId })((event) => {
            const code = event.exitCode === null ? "" : " (" + String(event.exitCode) + ")";
            term.write("\r\n" + t("vela.terminal.exited", { code }) + "\r\n");
          }),
        );
        disposables.push(
          term.onData((data) => {
            if (!terminalId) return;
            void services.terminalService
              .write({ terminalId, data })
              .catch(() => undefined);
          }),
        );

        term.focus();
      } catch (error) {
        if (!disposed) {
          const message = error instanceof Error ? error.message : String(error);
          term.write("\r\n" + t("vela.terminal.startFailed", { message }) + "\r\n");
        }
      }
    })();

    let lastCols = term.cols;
    let lastRows = term.rows;
    const resizeObserver = new ResizeObserver(() => {
      if (disposed || element.clientWidth === 0 || element.clientHeight === 0) return;
      try {
        fitAddon.fit();
      } catch {
        return;
      }
      if (!terminalId) return;
      if (term.cols === lastCols && term.rows === lastRows) return;
      lastCols = term.cols;
      lastRows = term.rows;
      void services.terminalService
        .resize({ terminalId, cols: term.cols, rows: term.rows })
        .catch(() => undefined);
    });
    resizeObserver.observe(element);

    return () => {
      disposed = true;
      themeObserver.disconnect();
      resizeObserver.disconnect();
      for (const disposable of disposables) disposable.dispose();
      if (terminalId) {
        void services.terminalService.dispose({ terminalId }).catch(() => undefined);
      }
      term.dispose();
    };
  }, [services, rootPath]);

  return <div ref={containerRef} className="h-full min-h-0 w-full bg-[var(--color-panel)]" />;
}

/**
 * 从 CSS token 读取终端配色。
 *
 * 只映射核心四色：完整 ANSI 调色板等主题 token 落地后再补齐
 * （ZCode 有整套 `--color-terminal-*`）。
 */
function readTerminalTheme(): ITheme {
  const style = getComputedStyle(document.documentElement);
  const read = (name: string, fallback: string): string =>
    style.getPropertyValue(name).trim() || fallback;

  return {
    background: read("--color-panel", "#191919"),
    foreground: read("--color-foreground", "#ececec"),
    cursor: read("--color-foreground", "#ececec"),
    selectionBackground: read("--color-border-hover", "rgba(255, 255, 255, 0.17)"),
  };
}
