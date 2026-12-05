import {
  Fragment,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import {
  AlertCircle,
  ChevronRight,
  ExternalLink,
  FileCode2,
  FileWarning,
  LoaderCircle,
} from "lucide-react";
import {
  FILE_IMAGE_READ_LIMITS,
  FILE_MEDIA_READ_LIMITS,
  FILE_TEXT_READ_LIMITS,
  getMediaPreviewFormat,
  inferImageMediaType,
  type MediaPreviewKind,
} from "@vela/shared";
import { useVelaServices, useVelaStore } from "../store/StoreProvider.js";
import { t } from "../i18n/messages.js";
import {
  CODE_HIGHLIGHT_MAX_CHARS,
  inferPreviewLanguage,
  isMermaidLanguage,
} from "../lib/codeViewerLanguage.js";
import { CodeBlock } from "streamdown";
import { MermaidBlock } from "./MermaidBlock.js";

/**
 * 只读文件预览。
 *
 * 读取与降级规则照 ZCode `PreviewPane.tsx` + `previewPaneContent.tsx`：
 * - 一次最多读 256KB（`FILE_TEXT_READ_LIMITS`）；
 * - 非二进制但被截断的文件不渲染半份文本，直接提示文件过大；
 * - 二进制文件提示不可预览；读取失败展示错误，而不是空白。
 * - 图片按扩展名分流到 `readImagePreview`（ZCode resolvePreviewPaneImageSource
 *   同职责；SVG 是文本且可能是脚本载体，同样不进 `<img>`，留在文本预览）。
 *
 * 文本视图照 ZCode `previewPaneCodeContent.tsx`：mermaid 文件渲染
 * `MermaidBlock`（ZCode 同款分支），其余按推断语言走 shiki 高亮 + 行号
 * （Streamdown `CodeBlock`，与正文代码块同一高亮管线）；超过
 * `CODE_HIGHLIGHT_MAX_CHARS` 的文本退回纯 `<pre>`——ZCode 的 @pierre/diffs
 * 有虚拟滚动，Vela 没有，用护栏替代。行内换行开关属于设置项，本轮未实现。
 */

type PreviewState =
  | { status: "loading" }
  | { status: "ready"; content: string }
  | { status: "image"; dataUrl: string }
  | { status: "media"; url: string; kind: MediaPreviewKind }
  | { status: "binary" }
  | { status: "too-large"; totalBytes: number }
  | { status: "error"; message: string };

/**
 * 图片底衬的棋盘格背景（照 ZCode `previewPaneImageContent.tsx` 的
 * `IMAGE_PREVIEW_CHECKERBOARD_CLASS`）：8px 双向渐变表达透明区域。
 */
const IMAGE_PREVIEW_CHECKERBOARD_CLASS =
  "[background-color:var(--color-background)] [background-image:linear-gradient(45deg,var(--color-surface)_25%,transparent_25%),linear-gradient(-45deg,var(--color-surface)_25%,transparent_25%),linear-gradient(45deg,transparent_75%,var(--color-surface)_75%),linear-gradient(-45deg,transparent_75%,var(--color-surface)_75%)] [background-position:0_0,0_4px,4px_-4px,-4px_0] [background-size:8px_8px]";

/** 图片预览（png/jpg/webp/gif/avif/bmp/ico/apng；svg 不在内）。 */
function resolvePreviewImageMediaType(relativePath: string): string | null {
  const mediaType = inferImageMediaType(relativePath);
  return mediaType && mediaType !== "image/svg+xml" ? mediaType : null;
}

/** 过大提示的上限按文件类型取对应读取上限。 */
function resolvePreviewLimitBytes(relativePath: string): number {
  if (resolvePreviewImageMediaType(relativePath))
    return FILE_IMAGE_READ_LIMITS.maxBytes;
  if (getMediaPreviewFormat(relativePath))
    return FILE_MEDIA_READ_LIMITS.maxBytes;
  return FILE_TEXT_READ_LIMITS.maxBytes;
}

/** base64 → 字节（照 ZCode `officeFilePreview.ts` 的 decodeBase64ToArrayBuffer）。 */
function decodeBase64ToUint8Array(dataBase64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(dataBase64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

export function PreviewPane({
  rootPath,
  relativePath,
}: {
  rootPath: string;
  relativePath: string;
}) {
  const { fileService } = useVelaServices();
  const setError = useVelaStore((store) => store.setError);
  const [state, setState] = useState<PreviewState>({ status: "loading" });
  // 面包屑段（ZCode normalizeBreadcrumbPathSegments 同职责）：按 / 拆相对路径。
  const pathSegments = useMemo(
    () => relativePath.split("/").filter(Boolean),
    [relativePath],
  );

  useEffect(() => {
    let disposed = false;
    setState({ status: "loading" });

    const imageMediaType = resolvePreviewImageMediaType(relativePath);
    if (imageMediaType) {
      void fileService
        .readImagePreview({ rootPath, relativePath })
        .then((result) => {
          if (disposed) return;
          if (result.truncated || !result.dataBase64) {
            setState({ status: "too-large", totalBytes: result.totalBytes });
            return;
          }
          setState({
            status: "image",
            dataUrl: `data:${imageMediaType};base64,${result.dataBase64}`,
          });
        })
        .catch((error: unknown) => {
          if (disposed) return;
          setState({
            status: "error",
            message: error instanceof Error ? error.message : String(error),
          });
        });

      return () => {
        disposed = true;
      };
    }

    const mediaFormat = getMediaPreviewFormat(relativePath);
    if (mediaFormat) {
      let objectUrl: string | null = null;
      void fileService
        .readMediaPreview({ rootPath, relativePath })
        .then((result) => {
          if (disposed) return;
          if (result.truncated || !result.dataBase64) {
            setState({ status: "too-large", totalBytes: result.totalBytes });
            return;
          }
          // ZCode mediaPreviewService 的 base64 回退路径同款：Blob + object URL，
          // 不引自定义协议就能让 <audio>/<video> 以 mediaType 正确解码。
          objectUrl = URL.createObjectURL(
            new Blob([decodeBase64ToUint8Array(result.dataBase64)], {
              type: result.mediaType,
            }),
          );
          setState({ status: "media", url: objectUrl, kind: mediaFormat.kind });
        })
        .catch((error: unknown) => {
          if (disposed) return;
          setState({
            status: "error",
            message: error instanceof Error ? error.message : String(error),
          });
        });

      return () => {
        disposed = true;
        if (objectUrl) URL.revokeObjectURL(objectUrl);
      };
    }

    void fileService
      .readTextFile({
        rootPath,
        relativePath,
        offset: 0,
        length: FILE_TEXT_READ_LIMITS.maxBytes,
      })
      .then((result) => {
        if (disposed) return;
        if (result.isBinary) {
          setState({ status: "binary" });
          return;
        }
        if (result.truncated) {
          setState({ status: "too-large", totalBytes: result.totalBytes });
          return;
        }
        setState({ status: "ready", content: result.content });
      })
      .catch((error: unknown) => {
        if (disposed) return;
        setState({
          status: "error",
          message: error instanceof Error ? error.message : String(error),
        });
      });

    return () => {
      disposed = true;
    };
  }, [fileService, rootPath, relativePath]);

  /** 照 ZCode `resolveMediaPlaybackErrorMessageId`：解码失败/格式不支持 vs 加载失败。 */
  const handleMediaError = (event: SyntheticEvent<HTMLMediaElement>) => {
    const code = event.currentTarget.error?.code;
    setState({
      status: "error",
      message:
        code === 3 || code === 4
          ? t("codeViewer.mediaUnsupported")
          : t("codeViewer.mediaLoadFailed"),
    });
  };

  if (state.status === "loading") {
    return (
      <PreviewNotice
        icon={<LoaderCircle className="size-4 animate-spin" />}
        title={
          resolvePreviewImageMediaType(relativePath)
            ? t("codeViewer.loadingImage")
            : getMediaPreviewFormat(relativePath)
              ? t("codeViewer.loadingMedia")
              : t("codeViewer.loadingFile")
        }
      />
    );
  }

  if (state.status === "binary") {
    return (
      <PreviewNotice
        icon={<FileWarning className="size-4" />}
        title={t("codeViewer.binary")}
      />
    );
  }

  if (state.status === "too-large") {
    return (
      <PreviewNotice
        icon={<FileWarning className="size-4" />}
        title={t("codeViewer.fileTooLarge")}
        description={t("vela.preview.tooLargeDescription", {
          size: formatBytes(state.totalBytes),
          limit: formatBytes(resolvePreviewLimitBytes(relativePath)),
        })}
      />
    );
  }

  if (state.status === "error") {
    return (
      <PreviewNotice
        icon={<AlertCircle className="size-4" />}
        title={t("codeViewer.loadFailed")}
        description={state.message}
      />
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* header 照 ZCode `PreviewPane.tsx`（1560-1601 行）：h-10、bg-surface/30、
          面包屑路径（目录段 subtle + ChevronRight 分隔 + 文件名 foreground 带图标）、
          右侧动作区 pr-1.5。Vela 没有下拉菜单体系，只保留「在编辑器中打开」。 */}
      <div className="flex h-10 min-w-0 flex-none items-center gap-2 border-b border-[var(--color-border)] bg-[var(--color-surface)]/30">
        <div
          className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto px-3 text-ui-base [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          title={relativePath}
        >
          {pathSegments.slice(0, -1).map((segment, index) => (
            <Fragment key={`${index}:${segment}`}>
              <span className="shrink-0 text-[var(--color-foreground-subtle)]">
                {segment}
              </span>
              <ChevronRight
                className="size-3.5 shrink-0 text-[var(--color-foreground-subtlest)]"
                strokeWidth={2}
                aria-hidden="true"
              />
            </Fragment>
          ))}
          <span className="inline-flex min-w-0 items-center gap-1 text-[var(--color-foreground)]">
            <FileCode2
              className="size-3.5 shrink-0"
              strokeWidth={1.8}
              aria-hidden="true"
            />
            <span className="truncate">
              {pathSegments.at(-1) ?? relativePath}
            </span>
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2 pr-1.5">
          {window.vela ? (
            <button
              type="button"
              title={t("chat.changeSummary.openInEditor")}
              aria-label={t("chat.changeSummary.openInEditor")}
              onClick={() => {
                // 只读预览不提供编辑；"在编辑器中打开"交给系统默认程序。
                const separator =
                  window.vela?.platform === "win32" ? "\\" : "/";
                const root = rootPath.replace(/[\\/]+$/, "");
                void window.vela?.openPath(
                  `${root}${separator}${relativePath.split("/").join(separator)}`,
                ).catch((error: unknown) => setError(error instanceof Error ? error.message : String(error)));
              }}
              className="flex size-7 shrink-0 items-center justify-center rounded-md text-[var(--color-foreground-subtle)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)]"
            >
              <ExternalLink className="size-3.5" strokeWidth={1.8} />
            </button>
          ) : null}
        </div>
      </div>
      {state.status === "image" ? (
        // 照 ZCode `ImagePreviewContent`（非 fitToContainer 分支）：原始尺寸展示，
        // 超出容器再被 max-h/max-w 压回；居中 + 10 单位内边距 + 棋盘格底衬。
        <div
          className={`relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-10 ${IMAGE_PREVIEW_CHECKERBOARD_CLASS}`}
        >
          <img
            alt={relativePath}
            className="h-auto max-h-full w-auto max-w-full object-contain"
            src={state.dataUrl}
          />
        </div>
      ) : state.status === "media" ? (
        // 照 ZCode `PreviewPaneMediaContent`：video 限高限宽 + 圆角，audio 全宽
        // 上限 2xl；播放失败按 MediaError code 区分"格式不支持"与"加载失败"。
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-[var(--color-background)] p-6">
          {state.kind === "video" ? (
            <video
              controls
              playsInline
              className="max-h-full max-w-full rounded-lg"
              preload="metadata"
              src={state.url}
              onError={handleMediaError}
            >
              {t("codeViewer.mediaUnsupported")}
            </video>
          ) : (
            <audio
              controls
              className="w-full max-w-2xl"
              preload="metadata"
              src={state.url}
              onError={handleMediaError}
            >
              {t("codeViewer.mediaUnsupported")}
            </audio>
          )}
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          {isMermaidLanguage(
            inferPreviewLanguage(relativePath, state.content),
          ) ? (
            // ZCode previewPaneCodeContent 的 mermaid 分支：图表预览接管，
            // 渲染预算与解析失败退回纯文本都由 MermaidBlock 内部处理。
            <div className="p-4">
              <MermaidBlock code={state.content} />
            </div>
          ) : state.content.length <= CODE_HIGHLIGHT_MAX_CHARS ? (
            // 与正文代码块同一 shiki 管线；预览是 chromeless 容器：
            // vela-code-preview 去掉 Streamdown 的语言徽标头/边框（ZCode
            // previewPaneCodeContent 的 CodeViewer 就是无头 + 行号形态）。
            <div className="vela-code-preview">
              <CodeBlock
                code={state.content}
                language={inferPreviewLanguage(relativePath, state.content)}
                lineNumbers
                className="[&>div]:my-0 [&>div]:rounded-none [&>div]:border-0 [&>div]:bg-transparent"
              />
            </div>
          ) : (
            <pre className="w-max min-w-full px-3 py-3 font-mono text-ui-sm leading-relaxed whitespace-pre text-[var(--color-foreground)] select-text">
              {state.content}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

function PreviewNotice({
  icon,
  title,
  description,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
      <span className="text-[var(--color-foreground-subtlest)]">{icon}</span>
      <span className="text-ui-base text-[var(--color-foreground-subtle)]">
        {title}
      </span>
      {description ? (
        <span className="max-w-sm break-words text-ui-sm text-[var(--color-foreground-subtlest)]">
          {description}
        </span>
      ) : null}
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
