import { useEffect, useState, type ReactNode } from "react";
import {
  AlertCircle,
  ExternalLink,
  FileWarning,
  LoaderCircle,
} from "lucide-react";
import { FILE_TEXT_READ_LIMITS } from "@vela/shared";
import { useVelaServices } from "../store/StoreProvider.js";
import { t } from "../i18n/messages.js";

/**
 * 只读文件预览。
 *
 * 读取与降级规则照 ZCode `PreviewPane.tsx` + `previewPaneContent.tsx`：
 * - 一次最多读 256KB（`FILE_TEXT_READ_LIMITS`）；
 * - 非二进制但被截断的文件不渲染半份文本，直接提示文件过大；
 * - 二进制文件提示不可预览；读取失败展示错误，而不是空白。
 *
 * 语法高亮、行号与换行开关属于下一批只读 CodeViewer（CodeMirror）的范围；
 * 本轮先把"真实读取 + 正确降级"跑通。
 */

type PreviewState =
  | { status: "loading" }
  | { status: "ready"; content: string }
  | { status: "binary" }
  | { status: "too-large"; totalBytes: number }
  | { status: "error"; message: string };

export function PreviewPane({
  rootPath,
  relativePath,
}: {
  rootPath: string;
  relativePath: string;
}) {
  const { fileService } = useVelaServices();
  const [state, setState] = useState<PreviewState>({ status: "loading" });

  useEffect(() => {
    let disposed = false;
    setState({ status: "loading" });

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

  if (state.status === "loading") {
    return (
      <PreviewNotice
        icon={<LoaderCircle className="size-4 animate-spin" />}
        title={t("codeViewer.loadingFile")}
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
          limit: formatBytes(FILE_TEXT_READ_LIMITS.maxBytes),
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
      <div className="flex h-9 flex-none items-center gap-2 border-b border-[var(--color-border)] px-2">
        <span
          className="min-w-0 flex-1 truncate text-ui-base text-[var(--color-foreground-subtle)]"
          title={relativePath}
        >
          {relativePath}
        </span>
        {window.vela ? (
          <button
            type="button"
            title={t("chat.changeSummary.openInEditor")}
            aria-label={t("chat.changeSummary.openInEditor")}
            onClick={() => {
              // 只读预览不提供编辑；"在编辑器中打开"交给系统默认程序。
              const separator = window.vela?.platform === "win32" ? "\\" : "/";
              const root = rootPath.replace(/[\\/]+$/, "");
              void window.vela?.openPath(
                `${root}${separator}${relativePath.split("/").join(separator)}`,
              );
            }}
            className="flex size-7 shrink-0 items-center justify-center rounded-md text-[var(--color-foreground-subtle)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)]"
          >
            <ExternalLink className="size-3.5" strokeWidth={1.8} />
          </button>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        <pre className="w-max min-w-full px-3 py-3 font-mono text-ui-sm leading-relaxed whitespace-pre text-[var(--color-foreground)] select-text">
          {state.content}
        </pre>
      </div>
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
