/**
 * 文件树与只读预览的领域类型。
 *
 * 形状对齐 ZCode `@zcode/shared` 的 `FileEntry` / `FileTextSlice`：
 * 目录条目带 `type` 与 `isSymbolicLink`，文本切片带 offset/bytesRead/totalBytes，
 * 调用方据此自行判断"二进制"与"文件过大"，而不是靠错误码猜。
 *
 * 唯一的差异是路径形态：ZCode 的 Host 按窗口 attachment 授权，接口直接收绝对路径；
 * Vela 是单机单 workspace，文件服务必须把路径限制在项目根内，因此用
 * `relativePath` 而不是绝对 `path`（见 `IFileService` 注释）。
 */

export type FileEntryType = "file" | "directory";

export interface FileEntry {
  name: string;
  /** 相对 workspace 根，分隔符统一为 `/`；根目录自身是空字符串。 */
  relativePath: string;
  type: FileEntryType;
  isSymbolicLink: boolean;
}

export interface FileTextSlice {
  relativePath: string;
  /** 二进制文件固定为空字符串；内容是否可用由 `isBinary` 决定。 */
  content: string;
  offset: number;
  bytesRead: number;
  totalBytes: number;
  truncated: boolean;
  isBinary: boolean;
}

/**
 * 文本读取上限，照 ZCode `fileService.ts` 的 `MAX_TEXT_READ_BYTES`。
 *
 * 读取必须走 file handle 的 offset/length：先 `readFile` 再切片会把整文件读进
 * utility process，打开一个多 GB 的日志就会连带拖死所有 Agent 会话。
 */
export const FILE_TEXT_READ_LIMITS = {
  defaultBytes: 256 * 1024,
  maxBytes: 256 * 1024,
} as const;
