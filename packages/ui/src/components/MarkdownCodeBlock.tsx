import { useEffect, useState } from "react";
import { useDismissOnApprovalNavigation } from "../store/StoreProvider.js";
import { createPortal } from "react-dom";
import { CodeBlock } from "streamdown";
import { Check, Copy, Download, Maximize2, WrapText, X } from "lucide-react";
import { cn } from "../lib/cn.js";
import { t } from "../i18n/messages.js";

/**
 * 代码块外壳（照 ZCode `ai-elements/code-block.tsx` 的控件子集）。
 *
 * 高亮仍交给 Streamdown（shiki 主题与宿主一致），这里只补它没有的两个控件：
 * - 自动换行：给 `<pre>` 打开 soft-wrap；
 * - 全屏预览：portal 里用同一个 CodeBlock 渲染，Esc / 遮罩关闭。
 * 复制与下载也由本组件提供（Streamdown 自带的 actions 在 styles.css 里隐藏，
 * 避免两组按钮重叠）。行号由 Streamdown 的 `lineNumbers` 渲染。
 */

const LANGUAGE_EXTENSIONS: Record<string, string> = {
  bash: "sh",
  sh: "sh",
  shell: "sh",
  zsh: "sh",
  c: "c",
  cpp: "cpp",
  csharp: "cs",
  css: "css",
  go: "go",
  html: "html",
  java: "java",
  javascript: "js",
  js: "js",
  json: "json",
  jsx: "jsx",
  kotlin: "kt",
  markdown: "md",
  md: "md",
  php: "php",
  python: "py",
  py: "py",
  ruby: "rb",
  rust: "rs",
  rs: "rs",
  scss: "scss",
  sql: "sql",
  swift: "swift",
  toml: "toml",
  tsx: "tsx",
  typescript: "ts",
  ts: "ts",
  vue: "vue",
  xml: "xml",
  yaml: "yaml",
  yml: "yml",
};

function downloadFileName(language: string): string {
  const extension =
    LANGUAGE_EXTENSIONS[language] ?? (language === "text" ? "txt" : language);
  return `code.${extension || "txt"}`;
}

export function MarkdownCodeBlock({
  code,
  language,
  children,
}: {
  code: string;
  language: string;
  children: React.ReactNode;
}) {
  const [wrap, setWrap] = useState(false);
  const [copied, setCopied] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  useDismissOnApprovalNavigation(fullscreen, () => setFullscreen(false));

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    if (!fullscreen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setFullscreen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [fullscreen]);

  function copyCode(): void {
    void navigator.clipboard.writeText(code).then(
      () => setCopied(true),
      () => undefined,
    );
  }

  function downloadCode(): void {
    const blob = new Blob([code], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = downloadFileName(language);
    anchor.click();
    URL.revokeObjectURL(url);
  }

  const buttonClass =
    "inline-flex size-7 items-center justify-center rounded-md text-[var(--color-foreground-subtle)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)]";

  return (
    <div
      data-vela-code-block="true"
      className={cn(
        "group/vela-code relative",
        wrap &&
          "[&_pre]:whitespace-pre-wrap [&_pre]:break-words [&_pre]:overflow-x-hidden",
      )}
    >
      {children}
      <div className="pointer-events-none absolute right-2 top-2 z-10 flex items-center gap-0.5 rounded-md border border-[var(--color-border)] bg-[var(--color-panel)]/90 px-0.5 py-0.5 opacity-0 shadow-xs backdrop-blur-sm transition-opacity group-hover/vela-code:opacity-100 focus-within:opacity-100">
        <button
          type="button"
          className={cn(
            buttonClass,
            "pointer-events-auto",
            wrap && "bg-[var(--color-selected)]",
          )}
          title={t("codeBlock.wrapLines")}
          aria-label={t("codeBlock.wrapLines")}
          aria-pressed={wrap}
          onClick={() => setWrap((value) => !value)}
        >
          <WrapText className="size-3.5" strokeWidth={1.8} />
        </button>
        <button
          type="button"
          className={cn(buttonClass, "pointer-events-auto")}
          title={t("codeBlock.copyCode")}
          aria-label={t("codeBlock.copyCode")}
          onClick={copyCode}
        >
          {copied ? (
            <Check className="size-3.5" strokeWidth={2} />
          ) : (
            <Copy className="size-3.5" strokeWidth={1.8} />
          )}
        </button>
        <button
          type="button"
          className={cn(buttonClass, "pointer-events-auto")}
          title={t("codeBlock.download")}
          aria-label={t("codeBlock.download")}
          onClick={downloadCode}
        >
          <Download className="size-3.5" strokeWidth={1.8} />
        </button>
        <button
          type="button"
          className={cn(buttonClass, "pointer-events-auto")}
          title={t("codeBlock.fullscreen")}
          aria-label={t("codeBlock.fullscreen")}
          onClick={() => setFullscreen(true)}
        >
          <Maximize2 className="size-3.5" strokeWidth={1.8} />
        </button>
      </div>

      {fullscreen
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-label={t("codeBlock.fullscreen")}
              className="fixed inset-0 z-[95] flex items-center justify-center bg-[var(--color-overlay)] p-6 animate-in fade-in-0 duration-100"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) setFullscreen(false);
              }}
            >
              <div className="flex max-h-full w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-panel)] shadow-[var(--shadow-menu)]">
                <div className="flex h-9 flex-none items-center justify-between border-b border-[var(--color-border)] px-3">
                  <span className="text-ui-sm font-medium text-[var(--color-foreground-subtle)]">
                    {language}
                  </span>
                  <button
                    type="button"
                    className={buttonClass}
                    title={t("codeBlock.closePreview")}
                    aria-label={t("codeBlock.closePreview")}
                    onClick={() => setFullscreen(false)}
                  >
                    <X className="size-3.5" strokeWidth={2} />
                  </button>
                </div>
                <div className="min-h-0 flex-1 overflow-auto">
                  <CodeBlock
                    code={code}
                    language={language}
                    lineNumbers
                    className="[&>div]:my-0 [&>div]:rounded-none [&>div]:border-0"
                  />
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
