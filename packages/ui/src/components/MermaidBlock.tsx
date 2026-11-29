import { createMermaidPlugin, type MermaidConfig } from "@streamdown/mermaid";
import { LoaderCircle, Maximize2 } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
  type HTMLAttributes,
} from "react";
import { cn } from "../lib/cn.js";
import { t } from "../i18n/messages.js";
import { DiagramPreviewDialog } from "./DiagramPreviewDialog.js";

type MermaidRenderState =
  | {
      status: "loading";
    }
  | {
      status: "ready";
      svg: string;
    }
  | {
      status: "plaintext";
    };

export interface MermaidBlockProps extends HTMLAttributes<HTMLDivElement> {
  code: string;
}

const mermaidPlugin = createMermaidPlugin();
let mermaidRenderQueue = Promise.resolve();
const MERMAID_COLOR_CANVAS_SENTINEL = "#010203";

// Mermaid 底层的 khroma 解析器不支持 Tailwind v4 常见的 oklab/color-mix 结果。
// 先让浏览器解析主题 token，再通过 canvas 采样成传统 rgb/rgba，避免把现代 CSS
// 颜色直接传给 Mermaid。颜色归一化是增强能力，无 DOM 时直接回退原值。
const canCreateDomElements =
  typeof document !== "undefined" &&
  typeof document.createElement === "function";
const mermaidColorResolverEl: HTMLSpanElement | null = canCreateDomElements
  ? document.createElement("span")
  : null;
const mermaidColorNormalizeCtx: CanvasRenderingContext2D | null = (() => {
  if (!canCreateDomElements) {
    return null;
  }

  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (ctx) {
    ctx.globalCompositeOperation = "copy";
  }
  return ctx;
})();

function enqueueMermaidRender<T>(task: () => Promise<T>): Promise<T> {
  const run = mermaidRenderQueue.then(task, task);
  mermaidRenderQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function hashMermaidCode(code: string): string {
  let hash = 2166136261;
  for (let index = 0; index < code.length; index += 1) {
    hash ^= code.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }

  return (hash >>> 0).toString(36);
}

function normalizeCssColorForMermaid(raw: string, fallback: string): string {
  if (
    !raw ||
    !mermaidColorResolverEl ||
    !mermaidColorNormalizeCtx ||
    !document.body
  ) {
    return raw || fallback;
  }

  try {
    document.body.appendChild(mermaidColorResolverEl);
    mermaidColorResolverEl.style.color = "";
    mermaidColorResolverEl.style.color = raw;
    const resolved = getComputedStyle(mermaidColorResolverEl).color;
    if (!resolved) {
      return fallback;
    }

    mermaidColorNormalizeCtx.clearRect(0, 0, 1, 1);
    mermaidColorNormalizeCtx.fillStyle = MERMAID_COLOR_CANVAS_SENTINEL;
    const sentinelFillStyle = mermaidColorNormalizeCtx.fillStyle;
    mermaidColorNormalizeCtx.fillStyle = resolved;
    // 如果 canvas 也不支持该颜色格式，fillStyle 会停在哨兵色，直接回退到 Mermaid 可解析的安全色。
    if (mermaidColorNormalizeCtx.fillStyle === sentinelFillStyle) {
      return fallback;
    }

    mermaidColorNormalizeCtx.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0, a = 255] =
      mermaidColorNormalizeCtx.getImageData(0, 0, 1, 1).data;
    const roundedAlpha = +(a / 255).toFixed(3);
    return roundedAlpha >= 1
      ? `rgb(${r}, ${g}, ${b})`
      : `rgba(${r}, ${g}, ${b}, ${roundedAlpha})`;
  } catch {
    return fallback;
  } finally {
    mermaidColorResolverEl.remove();
  }
}

function resolveCssColor(variableName: string, fallback: string): string {
  if (typeof document === "undefined" || !document.body) {
    return fallback;
  }

  const probe = document.createElement("span");
  probe.style.color = `var(${variableName})`;
  probe.style.pointerEvents = "none";
  probe.style.position = "absolute";
  probe.style.visibility = "hidden";
  document.body.appendChild(probe);
  const color = getComputedStyle(probe).color;
  probe.remove();

  return normalizeCssColorForMermaid(color, fallback);
}

function createMermaidConfig(resolvedTheme: "light" | "dark"): MermaidConfig {
  const background = resolveCssColor(
    "--color-card",
    resolvedTheme === "dark" ? "#18181b" : "#ffffff",
  );
  const surface = resolveCssColor(
    "--color-surface",
    resolvedTheme === "dark" ? "#27272a" : "#f4f4f5",
  );
  const accent = resolveCssColor(
    "--color-accent",
    resolvedTheme === "dark" ? "#1f2937" : "#f0f9ff",
  );
  const text = resolveCssColor(
    "--color-foreground",
    resolvedTheme === "dark" ? "#f4f4f5" : "#27272a",
  );
  const subtleText = resolveCssColor(
    "--color-foreground-subtle",
    resolvedTheme === "dark" ? "#a1a1aa" : "#52525b",
  );
  const border = resolveCssColor(
    "--color-border",
    resolvedTheme === "dark" ? "#3f3f46" : "#d4d4d8",
  );
  const rootStyle =
    typeof document === "undefined"
      ? null
      : getComputedStyle(document.documentElement);

  return {
    fontFamily:
      rootStyle?.getPropertyValue("--font-sans").trim() ||
      "ui-sans-serif, system-ui, sans-serif",
    htmlLabels: false,
    securityLevel: "strict",
    startOnLoad: false,
    suppressErrorRendering: true,
    theme: "base",
    themeVariables: {
      actorBkg: background,
      actorBorder: border,
      actorTextColor: text,
      background: "transparent",
      clusterBkg: surface,
      clusterBorder: border,
      edgeLabelBackground: resolveCssColor("--color-background", background),
      fontSize: rootStyle?.getPropertyValue("--text-ui-base").trim() || "14px",
      lineColor: subtleText,
      mainBkg: surface,
      nodeBorder: border,
      nodeTextColor: text,
      noteBkgColor: accent,
      noteTextColor: text,
      primaryBorderColor: border,
      primaryColor: surface,
      primaryTextColor: text,
      secondaryBorderColor: border,
      secondaryColor: accent,
      secondaryTextColor: text,
      signalColor: subtleText,
      signalTextColor: text,
      tertiaryBorderColor: border,
      tertiaryColor: background,
      tertiaryTextColor: text,
      textColor: text,
    },
    // 默认边标签会从主色派生底色，与宿主表面不一致；只调整图表内默认样式，
    // 不使用 !important 覆盖源码的 style / classDef，也不改写菱形、圆形等节点。
    // Vela 只有 --radius-panel 一个圆角 token，代替 ZCode 的 --radius-md/-sm。
    themeCSS: `
      .node text, .edgeLabel text { font-weight: 500; }
      .node rect.basic:not([rx]) { rx: var(--radius-panel); ry: var(--radius-panel); }
      .edgeLabel rect { opacity: 1; rx: var(--radius-panel); ry: var(--radius-panel); }
      .edge-thickness-normal { stroke-width: 1px; }
      .flowchart-link { stroke-linecap: round; stroke-linejoin: round; }
    `,
  };
}

// 主题来源：Vela 把「浅色 / 深色 / 系统」统一收敛成 <html class="dark">
// （theme.ts 的 applyThemePreference 是唯一写入点），读 class 即已解析的
// 真实主题；MutationObserver 监听 class 变化，偏好或系统主题切换时重渲染。
function useHtmlThemeRevision(): number {
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (typeof MutationObserver === "undefined") {
      return;
    }

    const observer = new MutationObserver(() => {
      setRevision((current) => current + 1);
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
    return () => observer.disconnect();
  }, []);

  return revision;
}

function resolveBrowserTheme(): "light" | "dark" {
  if (typeof document === "undefined") {
    return "light";
  }

  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

export function MermaidBlock({ code, className, ...props }: MermaidBlockProps) {
  const themeRevision = useHtmlThemeRevision();
  const renderIdPrefix = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const trimmedCode = code.trim();
  const resolvedTheme = resolveBrowserTheme();
  const mermaidConfig = useMemo(
    () => createMermaidConfig(resolvedTheme),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- themeRevision 只用于在主题切换时重算配置
    [resolvedTheme, themeRevision],
  );
  const renderKey = useMemo(
    () => `${resolvedTheme}:${themeRevision}:${hashMermaidCode(trimmedCode)}`,
    [resolvedTheme, themeRevision, trimmedCode],
  );
  const [renderState, setRenderState] = useState<MermaidRenderState>({
    status: "loading",
  });
  // 预览弹窗（ZCode CodeBlock 持有 preview 状态，Vela 的 mermaid 块是
  // chromeless 的，状态就近放这里）：双击图表或点 hover 按钮打开。
  const [previewOpen, setPreviewOpen] = useState(false);
  const openPreview = useCallback(() => {
    if (renderState.status === "ready") setPreviewOpen(true);
  }, [renderState.status]);

  useEffect(() => {
    let cancelled = false;

    if (!trimmedCode) {
      setRenderState({
        status: "plaintext",
      });
      return;
    }

    setRenderState({ status: "loading" });
    const renderId = `vela-mermaid-${renderIdPrefix}-${hashMermaidCode(renderKey)}`;

    void enqueueMermaidRender(async () => {
      const renderer = mermaidPlugin.getMermaid(mermaidConfig);
      return renderer.render(renderId, trimmedCode);
    })
      .then(({ svg }) => {
        if (!cancelled) {
          setRenderState({ status: "ready", svg });
        }
      })
      .catch(() => {
        if (!cancelled) {
          // Mermaid 解析失败常见于模型流式输出未完成或用户粘贴了非标准语法。
          // 退回纯文本能保留内容可读，避免用错误面板打断聊天阅读。
          setRenderState({ status: "plaintext" });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [mermaidConfig, renderIdPrefix, renderKey, trimmedCode]);

  return (
    <div
      className={cn("group/mermaid relative min-h-32 w-full", className)}
      data-mermaid-block=""
      {...props}
    >
      <div className="max-h-[420px] overflow-auto p-3 text-[var(--color-foreground)]">
        {renderState.status === "loading" ? (
          <div className="flex min-h-28 items-center justify-center gap-2 text-ui-base text-[var(--color-foreground-subtle)]">
            <LoaderCircle className="size-4 animate-spin" strokeWidth={1.8} />
            <span>{t("codeBlock.mermaid.loading")}</span>
          </div>
        ) : null}
        {renderState.status === "plaintext" ? (
          <pre className="m-0 min-h-28 min-w-max bg-transparent font-mono text-ui-base leading-relaxed text-[var(--color-foreground)]">
            {code}
          </pre>
        ) : null}
        {renderState.status === "ready" ? (
          <>
            {/* 放大预览入口（ZCode CodeBlockMermaidPreviewButton 的 chromeless 等价：
                hover 显现的角落按钮 + 双击图表，两个入口都开同一弹窗）。 */}
            <button
              type="button"
              aria-label={t("codeBlock.mermaid.openPreview")}
              title={t("codeBlock.mermaid.openPreview")}
              onClick={openPreview}
              className="absolute top-2 right-2 z-10 flex size-7 items-center justify-center rounded-lg border-[0.5px] border-[var(--color-border)] bg-[var(--color-panel)] text-[var(--color-foreground-subtle)] opacity-0 transition-opacity duration-150 outline-none hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)] focus-visible:opacity-100 group-hover/mermaid:opacity-100 motion-reduce:transition-none"
            >
              <Maximize2 className="size-3.5" strokeWidth={1.8} />
            </button>
            <div
              aria-label={t("codeBlock.mermaid.ariaLabel")}
              className="flex min-h-28 min-w-0 select-text items-center justify-center [&_svg]:h-auto [&_svg]:max-w-full"
              dangerouslySetInnerHTML={{ __html: renderState.svg }}
              role="img"
              onDoubleClick={openPreview}
            />
          </>
        ) : null}
      </div>

      {renderState.status === "ready" ? (
        <DiagramPreviewDialog
          open={previewOpen}
          onOpenChange={setPreviewOpen}
          svg={renderState.svg}
          title={t("codeBlock.mermaid.ariaLabel")}
        />
      ) : null}
    </div>
  );
}
