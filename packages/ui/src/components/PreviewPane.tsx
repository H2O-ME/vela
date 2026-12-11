import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  AlertCircle,
  ChevronRight,
  ExternalLink,
  FileWarning,
  LoaderCircle,
  X,
} from "lucide-react";
import {
  FILE_IMAGE_READ_LIMITS,
  FILE_MEDIA_READ_LIMITS,
  FILE_TEXT_READ_LIMITS,
  buildUnifiedDiff,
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
import {
  FileDisplayIcon,
  resolveFileDisplayDescriptor,
} from "../lib/fileDisplay.js";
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
  workspaceName,
  headerContainer,
  onClose,
  previewPatch,
}: {
  rootPath: string;
  relativePath: string;
  /** 工作区名（面包屑首段）；缺席时从相对路径首段开始。 */
  workspaceName?: string;
  /**
   * diff 快照（轮尾变更卡「审查」）：有值时渲染 before→after 的 unified diff，
   * 不再读磁盘全文——文件之后又被改过也不影响这次审查看到的轮内状态。
   */
  previewPatch?: { beforeContent: string | null; afterContent: string | null } | null;
  /**
   * 头部 portal 容器（ZCode `headerContainer` 同职责）：FileManagerPane 把
   * 唯一一条 40px 头部建在自己这里，PreviewPane 只往里写面包屑与动作，
   * 本地不再自带第二条 header——双 header 是截图里那条多余横线的主因。
   */
  headerContainer?: HTMLElement | null;
  /** 关闭预览（头部 X）；缺席时不渲染关闭钮（独立调用方自理生命周期）。 */
  onClose?(): void;
}) {
  const { fileService } = useVelaServices();
  const setError = useVelaStore((store) => store.setError);
  const [state, setState] = useState<PreviewState>({ status: "loading" });
  // 面包屑段（ZCode normalizeBreadcrumbPathSegments 同职责）：按 / 拆相对路径。
  const pathSegments = useMemo(
    () => relativePath.split("/").filter(Boolean),
    [relativePath],
  );
  const fileIconSrc = useMemo(
    () => resolveFileDisplayDescriptor(relativePath).fileIconSrc,
    [relativePath],
  );
  const breadcrumbScrollRef = useRef<HTMLDivElement | null>(null);
  const breadcrumbContentRef = useRef<HTMLDivElement | null>(null);
  const [breadcrumbMaskState, setBreadcrumbMaskState] = useState<
    "none" | "left" | "right" | "both"
  >("none");

  // 面包屑溢出遮罩（ZCode `BREADCRUMB_MASK_CLASS_BY_STATE` 同规则）：
  // 内容超宽时左右渐隐，长路径滚到末尾也能读全文件名。
  useEffect(() => {
    const viewport = breadcrumbScrollRef.current;
    const content = breadcrumbContentRef.current;
    if (!viewport || !content) {
      setBreadcrumbMaskState("none");
      return;
    }
    const update = () => {
      const maxLeft = content.scrollWidth - viewport.clientWidth;
      if (maxLeft <= 0) {
        setBreadcrumbMaskState("none");
        return;
      }
      const atLeft = viewport.scrollLeft <= 0;
      const atRight = viewport.scrollLeft >= maxLeft - 1;
      setBreadcrumbMaskState(atLeft ? "right" : atRight ? "left" : "both");
    };
    update();
    viewport.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(viewport);
    observer.observe(content);
    return () => {
      viewport.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [pathSegments, headerContainer]);

  useEffect(() => {
    // 路径变化时滚回最左？ZCode 滚到最右（文件名优先可见）。
    const viewport = breadcrumbScrollRef.current;
    if (viewport) viewport.scrollLeft = viewport.scrollWidth;
  }, [pathSegments]);

  useEffect(() => {
    // diff 快照优先：轮内 before/after 直接生成 patch，不读磁盘。
    if (previewPatch) {
      setState({
        status: "ready",
        content: buildUnifiedDiff(
          previewPatch.beforeContent ?? "",
          previewPatch.afterContent ?? "",
          relativePath,
          {
            beforeExists: previewPatch.beforeContent !== null,
            afterExists: previewPatch.afterContent !== null,
          },
        ),
      });
      return;
    }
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
  }, [fileService, previewPatch, rootPath, relativePath]);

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

  // 头部（照 ZCode `PreviewPane.tsx` header）：面包屑 + 右侧动作。
  // 有 headerContainer 时 portal 到 FileManagerPane 的唯一头部（ZCode 同机制），
  // 否则本地渲染一条（独立调用方）。两种形态共用同一份 JSX，不双写。
  const header = (
    <div
      className={
        headerContainer
          ? "flex h-10 min-w-0 items-center gap-2"
          : "flex h-10 min-w-0 flex-none items-center gap-2 border-b border-[var(--color-border)] bg-[var(--color-surface)]/30"
      }
    >
      <div
        ref={breadcrumbScrollRef}
        className="min-w-0 flex-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        title={relativePath}
      >
        <div
          ref={breadcrumbContentRef}
          className={`flex min-w-max items-center gap-0.5 px-3 text-ui-base text-[var(--color-foreground-subtle)] ${
            breadcrumbMaskState === "left"
              ? "[mask-image:linear-gradient(to_right,transparent_0,black_16px,black_100%)]"
              : breadcrumbMaskState === "right"
                ? "[mask-image:linear-gradient(to_right,black_0,black_calc(100%-16px),transparent_100%)]"
                : breadcrumbMaskState === "both"
                  ? "[mask-image:linear-gradient(to_right,transparent_0,black_16px,black_calc(100%-16px),transparent_100%)]"
                  : ""
          }`}
        >
          {workspaceName ? (
            <>
              <span className="shrink-0">{workspaceName}</span>
              <ChevronRight
                className="size-3.5 shrink-0 text-[var(--color-foreground-subtlest)]"
                strokeWidth={2}
                aria-hidden="true"
              />
            </>
          ) : null}
          {pathSegments.slice(0, -1).map((segment, index) => (
            <Fragment key={`${index}:${segment}`}>
              <span className="shrink-0">{segment}</span>
              <ChevronRight
                className="size-3.5 shrink-0 text-[var(--color-foreground-subtlest)]"
                strokeWidth={2}
                aria-hidden="true"
              />
            </Fragment>
          ))}
          <span className="inline-flex min-w-0 items-center gap-1 text-[var(--color-foreground)]">
            <FileDisplayIcon src={fileIconSrc} size={14} className="shrink-0" />
            <span className="truncate">
              {pathSegments.at(-1) ?? relativePath}
            </span>
          </span>
        </div>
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
        {onClose ? (
          <button
            type="button"
            aria-label={t("fileManager.closePreview")}
            title={t("fileManager.closePreview")}
            onClick={onClose}
            className="flex size-7 shrink-0 items-center justify-center rounded-md text-[var(--color-foreground-subtle)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)]"
          >
            <X className="size-3.5" strokeWidth={2} />
          </button>
        ) : null}
      </div>
    </div>
  );
  const headerNode = headerContainer
    ? createPortal(header, headerContainer)
    : header;

  if (state.status === "loading") {
    return (
      <>
        {headerNode}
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
      </>
    );
  }

  if (state.status === "binary") {
    return (
      <>
        {headerNode}
        <PreviewNotice
          icon={<FileWarning className="size-4" />}
          title={t("codeViewer.binary")}
        />
      </>
    );
  }

  if (state.status === "too-large") {
    return (
      <>
        {headerNode}
        <PreviewNotice
          icon={<FileWarning className="size-4" />}
          title={t("codeViewer.fileTooLarge")}
          description={t("vela.preview.tooLargeDescription", {
            size: formatBytes(state.totalBytes),
            limit: formatBytes(resolvePreviewLimitBytes(relativePath)),
          })}
        />
      </>
    );
  }

  if (state.status === "error") {
    return (
      <>
        {headerNode}
        <PreviewNotice
          icon={<AlertCircle className="size-4" />}
          title={t("codeViewer.loadFailed")}
          description={state.message}
        />
      </>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {headerNode}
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
