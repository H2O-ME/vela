import { open, readdir, stat } from "node:fs/promises";
import { join, normalize, resolve, sep } from "node:path";
import {
  FILE_IMAGE_READ_LIMITS,
  FILE_MEDIA_READ_LIMITS,
  FILE_TEXT_READ_LIMITS,
  WORKSPACE_FILE_LIST_LIMITS,
  getMediaPreviewFormat,
  inferImageMediaType,
  type FileEntry,
  type FileEntryType,
  type FileImageSlice,
  type FileMediaPreview,
  type FileTextSlice,
  type WorkspaceFileList,
} from "@vela/shared";

/**
 * 只读文件系统服务（供 UI 的文件树与只读预览使用）。
 *
 * 刻意只提供"读"能力：写入一律经由 Agent 工具（带权限裁决）完成。
 * 如果 UI 也能直接写文件，就会绕过权限系统，出现"用户批准了 Agent 才能改文件，
 * 但 UI 自己能随便改"的漏洞。
 *
 * 方法形状对齐 ZCode `packages/services/src/file/fileService.ts`：
 * - `readdir` 一次只读一个目录，文件树按需展开，不再一次性递归整棵树；
 * - `readTextFile` 用 file handle 的 offset/length 有界读取，二进制与截断状态
 *   通过结果字段返回。
 */

export class FileSystemService {
  async readdir(input: {
    rootPath: string;
    relativePath: string;
    includeHidden?: boolean;
  }): Promise<FileEntry[]> {
    const root = normalize(resolve(input.rootPath));
    const base = this.resolveInside(root, input.relativePath);
    // 读取失败必须上抛：文件树要把"被删除/无权限"显示在该目录行上。
    // 静默返回空数组会让用户以为目录真的空了。
    const entries = await readdir(base, { withFileTypes: true });

    const visible = entries.filter(
      // 与 ZCode 一致：默认隐藏 dotfiles，文件树显式要求时再展示
      // .gitignore / .env / .github 这类项目文件。
      (entry) => input.includeHidden === true || !entry.name.startsWith("."),
    );

    const resolved = await Promise.all(
      visible.map(async (entry) => {
        const absolutePath = join(base, entry.name);
        const type = await this.resolveEntryType(absolutePath, entry);
        return {
          name: entry.name,
          relativePath: joinRelative(input.relativePath, entry.name),
          type,
          isSymbolicLink: entry.isSymbolicLink(),
        } satisfies FileEntry;
      }),
    );

    return resolved.sort((left, right) => {
      if (left.type !== right.type) return left.type === "directory" ? -1 : 1;
      return left.name.localeCompare(right.name);
    });
  }

  /**
   * workspace 全量文件索引（composer @ 文件引用）。
   *
   * 迭代式深度优先遍历：不跟随符号链接目录（避免环），跳过固定忽略目录
   * （依赖产物 / VCS / 虚拟环境），隐藏目录默认保留（`.github` 里的工作流
   * 也是有效引用目标），只有 `.git` 这类显式列入忽略集的不进入。
   * 索引有硬上限，达到后停止遍历并标记 `truncated`——搜索面板只需可用子集，
   * 不能为了一次 @ 菜单把整个超大仓库读进来。
   */
  async listWorkspaceFiles(input: {
    rootPath: string;
    limit?: number;
  }): Promise<WorkspaceFileList> {
    const root = normalize(resolve(input.rootPath));
    const limit = clampFileListLimit(input.limit);
    const files: string[] = [];
    const stack: string[] = [""];
    let truncated = false;

    while (stack.length > 0) {
      const relativeDirectory = stack.pop() ?? "";
      const absoluteDirectory = this.resolveInside(root, relativeDirectory);
      let entries;
      try {
        entries = await readdir(absoluteDirectory, { withFileTypes: true });
      } catch {
        // 单个目录读失败（权限 / 竞态删除）不阻断整份索引；该目录直接跳过。
        continue;
      }

      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const relativePath = joinRelative(relativeDirectory, entry.name);
        if (entry.isDirectory()) {
          if (!WORKSPACE_FILE_LIST_IGNORED_DIRECTORIES.has(entry.name)) {
            stack.push(relativePath);
          }
          continue;
        }
        if (!entry.isFile()) continue;
        files.push(relativePath);
        if (files.length >= limit) {
          truncated = true;
          stack.length = 0;
          break;
        }
      }
    }

    files.sort((left, right) => left.localeCompare(right));
    return { files, truncated };
  }

  async readTextFile(input: {
    rootPath: string;
    relativePath: string;
    offset?: number;
    length?: number;
  }): Promise<FileTextSlice> {
    const root = normalize(resolve(input.rootPath));
    const target = this.resolveInside(root, input.relativePath);
    const fileStat = await stat(target);
    if (!fileStat.isFile()) throw new Error("fs.not-a-file");

    const offset = Math.max(0, Math.trunc(input.offset ?? 0));
    if (offset >= fileStat.size) {
      return {
        relativePath: input.relativePath,
        content: "",
        offset,
        bytesRead: 0,
        totalBytes: fileStat.size,
        truncated: false,
        isBinary: false,
      };
    }

    const targetLength = clampReadLength(input.length);
    const readLength = Math.min(targetLength, fileStat.size - offset);

    // 只读指定区间：`readFile` 会先整文件进内存，打开多 GB 日志会拖死
    // utility process（连带所有 Agent 会话）。
    const handle = await open(target, "r");
    try {
      const buffer = Buffer.allocUnsafe(readLength);
      const { bytesRead } = await handle.read(buffer, 0, readLength, offset);
      const chunk = buffer.subarray(0, bytesRead);
      const isBinary = isProbablyBinary(chunk);
      return {
        relativePath: input.relativePath,
        content: isBinary ? "" : chunk.toString("utf8"),
        offset,
        bytesRead,
        totalBytes: fileStat.size,
        truncated: offset + bytesRead < fileStat.size,
        isBinary,
      };
    } finally {
      await handle.close();
    }
  }

  async readImagePreview(input: {
    rootPath: string;
    relativePath: string;
  }): Promise<FileImageSlice> {
    const root = normalize(resolve(input.rootPath));
    const target = this.resolveInside(root, input.relativePath);
    const fileStat = await stat(target);
    if (!fileStat.isFile()) throw new Error("fs.not-a-file");
    const mediaType = inferImageMediaType(input.relativePath);

    // 超限直接按过大降级：图片必须整体进内存才能编码 base64，没有 offset 切片可言。
    if (fileStat.size > FILE_IMAGE_READ_LIMITS.maxBytes) {
      return {
        relativePath: input.relativePath,
        mediaType,
        dataBase64: "",
        totalBytes: fileStat.size,
        truncated: true,
      };
    }

    const handle = await open(target, "r");
    try {
      const buffer = Buffer.allocUnsafe(fileStat.size);
      const { bytesRead } = await handle.read(buffer, 0, fileStat.size, 0);
      return {
        relativePath: input.relativePath,
        mediaType,
        dataBase64: buffer.subarray(0, bytesRead).toString("base64"),
        totalBytes: fileStat.size,
        truncated: false,
      };
    } finally {
      await handle.close();
    }
  }

  async readMediaPreview(input: {
    rootPath: string;
    relativePath: string;
    maxBytes?: number;
  }): Promise<FileMediaPreview> {
    const root = normalize(resolve(input.rootPath));
    const target = this.resolveInside(root, input.relativePath);
    const fileStat = await stat(target);
    if (!fileStat.isFile()) throw new Error("fs.not-a-file");
    const format = getMediaPreviewFormat(input.relativePath);

    // 与 readImagePreview 同理：音频/视频必须整体进内存才能编码 base64。
    if (fileStat.size > clampMediaPreviewBytes(input.maxBytes)) {
      return {
        relativePath: input.relativePath,
        mediaType: format?.mediaType ?? "application/octet-stream",
        dataBase64: "",
        totalBytes: fileStat.size,
        truncated: true,
      };
    }

    const handle = await open(target, "r");
    try {
      const buffer = Buffer.allocUnsafe(fileStat.size);
      const { bytesRead } = await handle.read(buffer, 0, fileStat.size, 0);
      return {
        relativePath: input.relativePath,
        mediaType: format?.mediaType ?? "application/octet-stream",
        dataBase64: buffer.subarray(0, bytesRead).toString("base64"),
        totalBytes: fileStat.size,
        truncated: false,
      };
    } finally {
      await handle.close();
    }
  }

  /**
   * 软链接目录本身也要能进树；`Dirent.isDirectory()` 对链接返回 false，
   * 必须 stat 目标才知道该显示目录还是文件。链接失效时按文件处理，避免整目录读取失败。
   */
  private async resolveEntryType(
    absolutePath: string,
    entry: { isDirectory(): boolean; isSymbolicLink(): boolean },
  ): Promise<FileEntryType> {
    if (!entry.isSymbolicLink()) {
      return entry.isDirectory() ? "directory" : "file";
    }
    const target = await stat(absolutePath).catch(() => null);
    return target?.isDirectory() ? "directory" : "file";
  }

  private resolveInside(root: string, relativePath: string): string {
    const target =
      relativePath === "" ? root : normalize(resolve(root, relativePath));
    const withSeparator = root.endsWith(sep) ? root : root.concat(sep);
    if (target !== root && !target.startsWith(withSeparator)) {
      throw new Error("path.outside-workspace");
    }
    return target;
  }
}

/** 相对路径统一用 `/`，Windows 的 `join` 只用于拼绝对路径。 */
function joinRelative(parent: string, name: string): string {
  return parent === "" ? name : parent + "/" + name;
}

/**
 * 文件索引跳过的目录名：VCS、依赖、构建产物与虚拟环境。
 * 这是 ZCode `.zcodeignore` 默认段的子集（Vela 暂不支持用户自定义忽略规则）。
 */
const WORKSPACE_FILE_LIST_IGNORED_DIRECTORIES = new Set([
  ".git",
  ".svn",
  ".hg",
  "node_modules",
  "dist",
  "build",
  "out",
  "coverage",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  ".venv",
  "venv",
  "__pycache__",
  "target",
]);

function clampFileListLimit(limit?: number): number {
  if (!Number.isFinite(limit)) return WORKSPACE_FILE_LIST_LIMITS.defaultFiles;
  return Math.min(
    Math.max(Math.trunc(limit ?? WORKSPACE_FILE_LIST_LIMITS.defaultFiles), 1),
    WORKSPACE_FILE_LIST_LIMITS.maxFiles,
  );
}

function clampReadLength(length?: number): number {
  const safeLength = Number.isFinite(length)
    ? Math.trunc(length ?? FILE_TEXT_READ_LIMITS.defaultBytes)
    : FILE_TEXT_READ_LIMITS.defaultBytes;
  return Math.min(Math.max(safeLength, 1), FILE_TEXT_READ_LIMITS.maxBytes);
}

/** 媒体预览字节数夹取（照 ZCode `clampMediaPreviewBytes`）。 */
function clampMediaPreviewBytes(length?: number): number {
  const safeLength = Number.isFinite(length)
    ? Math.trunc(length ?? FILE_MEDIA_READ_LIMITS.defaultBytes)
    : FILE_MEDIA_READ_LIMITS.defaultBytes;
  return Math.min(Math.max(safeLength, 1), FILE_MEDIA_READ_LIMITS.maxBytes);
}

/**
 * 判定二进制，照 ZCode 的启发式：出现 NUL 直接判二进制；
 * 控制字符占比超过 30% 也按二进制处理，避免把乱码渲染成一屏替换符。
 */
function isProbablyBinary(buffer: Buffer): boolean {
  if (buffer.length === 0) return false;
  let suspiciousBytes = 0;
  for (const value of buffer) {
    if (value === 0) return true;
    const isCommonWhitespace =
      value === 9 || value === 10 || value === 12 || value === 13;
    const isControlChar =
      (value >= 1 && value <= 8) ||
      (value >= 14 && value <= 31) ||
      value === 127;
    if (!isCommonWhitespace && isControlChar) suspiciousBytes += 1;
  }
  return suspiciousBytes / buffer.length > 0.3;
}
