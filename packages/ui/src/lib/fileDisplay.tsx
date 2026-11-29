import { useEffect, useState, type ReactElement } from "react";
import {
  DEFAULT_FILE_ICON_NAME,
  normalizePath,
  resolveIconName,
} from "./fileDisplayHelpers.js";

/**
 * 文件类型图标（material-icons SVG）。
 *
 * 移植自 ZCode `packages/ui/src/lib/fileDisplay.tsx`：
 * - 图标资源在 renderer 的 `public/material-icons/`，按运行时 base URL 解析，
 *   desktop 的 file:// 协议下必须用相对 base，否则全部 404；
 * - 图标加载失败时逐级兜底 document.svg → 内联 data URL，保证任何环境都有稳定占位。
 */

export const INLINE_FALLBACK_FILE_ICON_SRC =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none"><path d="M4.5 1.5h4.586L12.5 4.914V13a1.5 1.5 0 0 1-1.5 1.5h-6A1.5 1.5 0 0 1 3.5 13V3A1.5 1.5 0 0 1 5 1.5Z" stroke="%2394A3B8" stroke-width="1.2" stroke-linejoin="round"/><path d="M9 1.75V5h3.25" stroke="%2394A3B8" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  );

export interface FileDisplayDescriptor {
  fileIcon: string;
  fileIconSrc: string;
  fileName: string;
  /** 相对 `basePath` 的目录部分（含尾斜杠）；文件在根目录时为 null。 */
  filePath: string | null;
  normalizedPath: string;
}

export interface FileDisplayOptions {
  /** 绝对前缀；给出后 `filePath` 用相对它的路径，面板里不重复 workspace 绝对路径。 */
  basePath?: string;
  kind?: "file" | "directory";
  showIcon?: boolean;
  showFilePath?: boolean;
  iconSize?: number;
  className?: string;
  fileNameClassName?: string;
  filePathClassName?: string;
}

function resolveMaterialIconBasePath(): string {
  const baseUrl =
    typeof import.meta !== "undefined" &&
    typeof import.meta.env?.BASE_URL === "string"
      ? import.meta.env.BASE_URL
      : "/";

  // web 端 public 资源挂在根路径下，desktop 端则使用 file:// + base="./"。
  // 图标路径必须基于运行时 base URL 生成，desktop/web 才能都命中各自的 public/material-icons。
  return `${baseUrl.replace(/\/?$/, "/")}material-icons`;
}

export function buildMaterialFileIconSrc(iconName: string): string {
  return `${resolveMaterialIconBasePath()}/${iconName}.svg`;
}

function resolveFallbackFileIconSrc(currentSrc: string): string | null {
  const defaultIconSrc = buildMaterialFileIconSrc(DEFAULT_FILE_ICON_NAME);
  if (currentSrc === INLINE_FALLBACK_FILE_ICON_SRC) {
    return null;
  }

  if (currentSrc === defaultIconSrc || currentSrc.endsWith("/document.svg")) {
    // 默认素材本身也不存在时退回内置 data URL，保证不同运行环境都至少有稳定占位。
    return INLINE_FALLBACK_FILE_ICON_SRC;
  }

  return defaultIconSrc;
}

export function resolveFileDisplayDescriptor(
  filePath: string,
  options: Pick<FileDisplayOptions, "basePath" | "kind"> = {},
): FileDisplayDescriptor {
  const normalizedPath = normalizePath(filePath);
  const lastSlash = normalizedPath.lastIndexOf("/");
  const fileName =
    lastSlash === -1 ? normalizedPath : normalizedPath.slice(lastSlash + 1);
  const fileIcon =
    options.kind === "directory" ? "folder" : resolveIconName(fileName);
  const relativePath = stripBasePath(normalizedPath, options.basePath);

  return {
    fileIcon,
    fileIconSrc: buildMaterialFileIconSrc(fileIcon),
    fileName,
    filePath: buildDirectoryPath(relativePath, fileName),
    normalizedPath,
  };
}

/** 去掉 `basePath` 前缀（ZCode `stripBasePath` 同规则）；不匹配时原样返回。 */
function stripBasePath(path: string, basePath?: string): string {
  if (!basePath) return path;
  const normalizedPath = path.replace(/\/+$/, "");
  const normalizedBase = normalizePath(basePath).replace(/\/+$/, "");
  if (normalizedPath === normalizedBase) return "";
  if (normalizedPath.startsWith(`${normalizedBase}/`)) {
    return normalizedPath.slice(normalizedBase.length + 1);
  }
  return path;
}

/** 目录部分（含尾斜杠）；文件在根目录时返回 null——没有可展示的路径段。 */
function buildDirectoryPath(path: string, fileName: string): string | null {
  const slashIndex = path.lastIndexOf(`/${fileName}`);
  if (slashIndex === -1) return null;
  const directory = path.slice(0, slashIndex + 1);
  return directory.length > 0 ? directory : null;
}

/** 单行文件展示（ZCode `FileDisplayInline`）：图标 + 文件名 + 目录。 */
export function FileDisplayInline({
  path,
  options,
}: {
  path: string;
  options?: FileDisplayOptions;
}): ReactElement {
  const descriptor = resolveFileDisplayDescriptor(path, {
    basePath: options?.basePath,
    kind: options?.kind,
  });
  const [fileIconSrc, setFileIconSrc] = useState(descriptor.fileIconSrc);

  useEffect(() => {
    // 候选列表会复用行组件：过滤后 path 变了但 state 没重置，就会把上一行的
    // 图标串到下一行（ZCode 同一处 bug 的修法）。
    setFileIconSrc(descriptor.fileIconSrc);
  }, [descriptor.fileIconSrc]);

  return (
    <span
      className={
        options?.className ?? "inline-flex max-w-full items-center gap-1"
      }
    >
      {options?.showIcon !== false ? (
        <img
          src={fileIconSrc}
          alt=""
          width={options?.iconSize ?? 16}
          height={options?.iconSize ?? 16}
          className="shrink-0"
          aria-hidden="true"
          onError={() => {
            const fallbackSrc = resolveFallbackFileIconSrc(fileIconSrc);
            if (!fallbackSrc) return;
            setFileIconSrc(fallbackSrc);
          }}
        />
      ) : null}
      <span
        className={
          options?.fileNameClassName ??
          "truncate text-ui-base font-medium text-[var(--color-foreground)]"
        }
      >
        {descriptor.fileName}
      </span>
      {options?.showFilePath && descriptor.filePath ? (
        <span
          className={
            options.filePathClassName ??
            "truncate text-ui-base text-[var(--color-foreground-subtlest)]"
          }
        >
          {descriptor.filePath}
        </span>
      ) : null}
    </span>
  );
}

export function FileDisplayIcon({
  src,
  size = 16,
  className,
}: {
  src: string;
  size?: number;
  className?: string;
}): ReactElement {
  const [fileIconSrc, setFileIconSrc] = useState(src);

  useEffect(() => {
    // 列表项会复用同一套文件图标节点：只在首渲染保留旧 src，
    // 切到下一条文件记录后会把上一条的 fallback 状态串过来，这里同步重置。
    setFileIconSrc(src);
  }, [src]);

  return (
    <img
      src={fileIconSrc}
      alt=""
      width={size}
      height={size}
      className={className}
      aria-hidden="true"
      onError={() => {
        const fallbackSrc = resolveFallbackFileIconSrc(fileIconSrc);
        if (!fallbackSrc) {
          return;
        }
        setFileIconSrc(fallbackSrc);
      }}
    />
  );
}
