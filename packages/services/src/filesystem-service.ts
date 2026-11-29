import { open, readdir, stat } from "node:fs/promises";
import { join, normalize, resolve, sep } from "node:path";
import {
  FILE_IMAGE_READ_LIMITS,
  FILE_MEDIA_READ_LIMITS,
  FILE_TEXT_READ_LIMITS,
  WORKSPACE_FILE_LIST_LIMITS,
  WORKSPACE_FILE_SEARCH_DISPLAY_CAP,
  getMediaPreviewFormat,
  inferImageMediaType,
  type FileEntry,
  type FileEntryType,
  type FileImageSlice,
  type FileMediaPreview,
  type FileTextSlice,
  type WorkspaceFileList,
  type WorkspaceFileSearchResult,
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
  /**
   * `@` 文件搜索的索引缓存（按 workspace 根）。
   *
   * `listWorkspaceFiles` 每次调用都重扫一遍；搜索面板每次键入都用它会反复
   * 遍历整个仓库。ZCode 用 `ensureWorkspaceFileIndex` 缓存、文件变化时才
   * refresh；这里同样按 root 缓存，`refresh: true` 强制重建。
   */
  private readonly workspaceFileIndex = new Map<
    string,
    { files: string[]; truncated: boolean }
  >();
  private readonly workspaceFileIndexInflight = new Map<
    string,
    Promise<{ files: string[]; truncated: boolean }>
  >();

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

  /**
   * workspace 文件搜索（composer `@` 引用的真正数据源）。
   *
   * 与 `listWorkspaceFiles` 的区别（这是修复 `@` 找不到文件的关键）：
   * - 索引按 rootPath 缓存，**遍历到 `maxFiles` 才停**，不再受默认 4000 条限制；
   * - 查询在服务端按 ZCode `getWorkspaceFileSearchCandidateScore` 的同级规则打分
   *   （文件名前缀 > 文件名子串 > 相对路径 > 逐字符子序列），
   *   客户端只渲染结果，不在"缺少文件的子集"上做模糊过滤。
   *
   * 缓存只按 rootPath 建一次；文件系统变化后由调用方传 `refresh: true`
   * （ZCode `ensureWorkspaceFileIndex` 的 refresh 同语义）。
   */
  async searchWorkspaceFiles(input: {
    rootPath: string;
    query: string;
    limit?: number;
    refresh?: boolean;
  }): Promise<WorkspaceFileSearchResult> {
    const root = normalize(resolve(input.rootPath));
    const index = await this.ensureWorkspaceFileIndex(
      root,
      input.refresh === true,
    );
    const requested = Number.isFinite(input.limit)
      ? Math.trunc(input.limit ?? WORKSPACE_FILE_SEARCH_DISPLAY_CAP)
      : WORKSPACE_FILE_SEARCH_DISPLAY_CAP;
    const limit = Math.min(
      WORKSPACE_FILE_SEARCH_DISPLAY_CAP,
      Math.max(0, requested),
    );
    if (limit === 0) return { files: [], truncated: index.truncated };

    const query = input.query.trim().toLowerCase();
    if (query.length === 0) {
      // 空 query 给"字母序前 limit 条"：打开 @ 面板时的预览列表。
      return {
        files: index.files.slice(0, limit),
        truncated: index.truncated,
      };
    }

    // top-K 插入，避免对上万条路径全排序。
    const best: Array<{ path: string; score: number; order: number }> = [];
    for (const [order, path] of index.files.entries()) {
      const score = scoreWorkspaceFilePath(path, query);
      if (score === null) continue;
      const worst = best[best.length - 1];
      if (
        worst !== undefined &&
        best.length >= limit &&
        (score > worst.score || (score === worst.score && order >= worst.order))
      ) {
        continue;
      }
      let low = 0;
      let high = best.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        const item = best[mid]!;
        if (
          score < item.score ||
          (score === item.score && order < item.order)
        ) {
          high = mid;
        } else {
          low = mid + 1;
        }
      }
      best.splice(low, 0, { path, score, order });
      if (best.length > limit) best.pop();
    }
    return { files: best.map((item) => item.path), truncated: index.truncated };
  }

  /** 按 rootPath 缓存文件索引；并发请求合并成一次遍历。 */
  private async ensureWorkspaceFileIndex(
    root: string,
    refresh: boolean,
  ): Promise<{ files: string[]; truncated: boolean }> {
    if (!refresh) {
      const cached = this.workspaceFileIndex.get(root);
      if (cached) return cached;
      const pending = this.workspaceFileIndexInflight.get(root);
      if (pending) return pending;
    }
    const request = this.buildWorkspaceFileIndex(root).finally(() => {
      this.workspaceFileIndexInflight.delete(root);
    });
    this.workspaceFileIndexInflight.set(root, request);
    const index = await request;
    this.workspaceFileIndex.set(root, index);
    return index;
  }

  /** 全量遍历（上限 `maxFiles`），供搜索使用。 */
  private async buildWorkspaceFileIndex(
    root: string,
  ): Promise<{ files: string[]; truncated: boolean }> {
    const limit = WORKSPACE_FILE_LIST_LIMITS.maxFiles;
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

/**
 * workspace 文件路径打分。
 *
 * 逐条对齐 ZCode `packages/shared/src/workspaceFileSearch.ts` 的
 * `getWorkspaceFileSearchCandidateScore`：文件名命中优于路径命中，前缀优于子串，
 * 完全不含 query 时退回"逐字符子序列"（容忍 `abc` 命中 `a/b/c.ts`）。
 * 返回 null 表示不匹配；数值越小越靠前。
 *
 * `path` / `query` 约定已归一化（trim + 小写），避免热路径反复转换。
 */
function scoreWorkspaceFilePath(path: string, query: string): number | null {
  const slashIndex = path.lastIndexOf("/");
  const name = slashIndex >= 0 ? path.slice(slashIndex + 1) : path;

  const nameScore = scoreNormalizedText(name, query);
  const pathScore = scoreNormalizedText(path, query);

  // 文件名命中加 0 档、路径命中加 +25 档（ZCode 同权重）：
  // 同一个 query 优先出"文件名就是它"的结果。
  const best = Math.min(
    nameScore ?? Number.POSITIVE_INFINITY,
    pathScore !== null ? pathScore + 25 : Number.POSITIVE_INFINITY,
  );
  return Number.isFinite(best) ? best : null;
}

function scoreNormalizedText(text: string, query: string): number | null {
  if (!text) return null;
  if (text.startsWith(query)) return text.length - query.length;

  const substringIndex = text.indexOf(query);
  if (substringIndex !== -1) return 100 + substringIndex;

  // 子序列匹配：query 的字符按顺序出现在 text 里即可（`abc` 命中 `a/b/c.ts`）。
  let score = 200;
  let searchStart = 0;
  for (const char of query) {
    const foundIndex = text.indexOf(char, searchStart);
    if (foundIndex === -1) return null;
    score += foundIndex - searchStart;
    searchStart = foundIndex + 1;
  }
  return score + (text.length - query.length);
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
