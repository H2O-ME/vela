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
  normalizedPath: string;
}

function resolveMaterialIconBasePath(): string {
  const baseUrl =
    typeof import.meta !== "undefined" && typeof import.meta.env?.BASE_URL === "string"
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
  options: { kind?: "file" | "directory" } = {},
): FileDisplayDescriptor {
  const normalizedPath = normalizePath(filePath);
  const lastSlash = normalizedPath.lastIndexOf("/");
  const fileName = lastSlash === -1 ? normalizedPath : normalizedPath.slice(lastSlash + 1);
  const fileIcon = options.kind === "directory" ? "folder" : resolveIconName(fileName);

  return {
    fileIcon,
    fileIconSrc: buildMaterialFileIconSrc(fileIcon),
    fileName,
    normalizedPath,
  };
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
