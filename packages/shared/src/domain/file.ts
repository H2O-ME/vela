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
 * 图片预览的扩展名 → media type（照 ZCode `codeViewer.ts` 的
 * `IMAGE_EXTENSION_TO_MEDIA_TYPE`）。调用方决定是否排除 svg：
 * SVG 是文本且可能是脚本载体，ZCode 的图片预览同样不把它送进 `<img>`。
 */
const IMAGE_EXTENSION_MEDIA_TYPES: Record<string, string> = {
  apng: "image/apng",
  avif: "image/avif",
  bmp: "image/bmp",
  gif: "image/gif",
  ico: "image/x-icon",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  png: "image/png",
  svg: "image/svg+xml",
  webp: "image/webp",
};

/** 按扩展名推断图片 media type；未知扩展返回 null。 */
export function inferImageMediaType(path: string): string | null {
  const leaf = path.split(/[\\/]/).pop() ?? "";
  const dot = leaf.lastIndexOf(".");
  if (dot <= 0) return null;
  const extension = leaf.slice(dot + 1).toLowerCase();
  return IMAGE_EXTENSION_MEDIA_TYPES[extension] ?? null;
}

/** 图片预览的读取上限（ZCode media preview 同量级；超过按过大降级）。 */
export const FILE_IMAGE_READ_LIMITS = {
  maxBytes: 20 * 1024 * 1024,
} as const;

/** 图片预览切片：`dataBase64` 在超过上限时为空串，`truncated` 表达过大。 */
export interface FileImageSlice {
  relativePath: string;
  mediaType: string | null;
  dataBase64: string;
  totalBytes: number;
  truncated: boolean;
}

/** 媒体预览（音频/视频）的格式条目（照 ZCode `media-preview.ts`）。 */
export type MediaPreviewKind = "audio" | "video";

export interface MediaPreviewFormat {
  extension: string;
  kind: MediaPreviewKind;
  mediaType: string;
}

/** 与 ZCode 完全一致的 11 种可预览媒体扩展。 */
export const MEDIA_PREVIEW_FORMATS: readonly MediaPreviewFormat[] = [
  { extension: ".mp4", kind: "video", mediaType: "video/mp4" },
  { extension: ".mov", kind: "video", mediaType: "video/quicktime" },
  { extension: ".webm", kind: "video", mediaType: "video/webm" },
  { extension: ".m4v", kind: "video", mediaType: "video/x-m4v" },
  { extension: ".mp3", kind: "audio", mediaType: "audio/mpeg" },
  { extension: ".wav", kind: "audio", mediaType: "audio/wav" },
  { extension: ".m4a", kind: "audio", mediaType: "audio/mp4" },
  { extension: ".ogg", kind: "audio", mediaType: "audio/ogg" },
  { extension: ".opus", kind: "audio", mediaType: "audio/opus" },
  { extension: ".flac", kind: "audio", mediaType: "audio/flac" },
  { extension: ".weba", kind: "audio", mediaType: "audio/webm" },
];

/** 按扩展名匹配媒体预览格式；不匹配返回 null。 */
export function getMediaPreviewFormat(path: string): MediaPreviewFormat | null {
  const normalizedPath = path.replace(/\\/g, "/").toLowerCase();
  return (
    MEDIA_PREVIEW_FORMATS.find(({ extension }) =>
      normalizedPath.endsWith(extension),
    ) ?? null
  );
}

/** 媒体预览的读取上限（ZCode `clampMediaPreviewBytes` 同值）。 */
export const FILE_MEDIA_READ_LIMITS = {
  defaultBytes: 4 * 1024 * 1024,
  maxBytes: 8 * 1024 * 1024,
} as const;

/** 媒体预览切片：`dataBase64` 在超过上限时为空串，`truncated` 表达过大。 */
export interface FileMediaPreview {
  relativePath: string;
  mediaType: string;
  dataBase64: string;
  totalBytes: number;
  truncated: boolean;
}

/**
 * 文件树变更通知（ZCode `WorkspaceFileTree` 的 fs watcher 对应物）。
 *
 * 只带变化路径供客户端决定是否刷新已展开目录；不推送目录内容，
 * 树仍按需 `readdir`，避免一次 agent 批量写入触发整棵树重传。
 */
export interface FileTreeChange {
  rootPath: string;
  /** 相对 workspace 根；事件合并窗口内的去重路径。 */
  paths: string[];
}

/**
 * workspace 全量文件索引（供 composer 的 @ 文件引用搜索）。
 *
 * 对齐 ZCode `listWorkspaceFiles*` 的语义：只返回相对路径、结果有上限，
 * `truncated` 表达"仓库太大，索引未覆盖全部文件"。
 * 偏离：ZCode 走列式打包 + 分块拉取 + .zcodeignore 指纹缓存；Vela 单机
 * workspace 规模小，直接返回字符串数组，忽略规则是服务端固定集合。
 */
export interface WorkspaceFileList {
  /** 相对 workspace 根，分隔符统一为 `/`，已排序。 */
  files: string[];
  truncated: boolean;
}

export const WORKSPACE_FILE_LIST_LIMITS = {
  defaultFiles: 4_000,
  maxFiles: 20_000,
} as const;

/**
 * workspace 文件搜索结果（composer `@` 引用的数据源）。
 *
 * 为什么需要服务端搜索：`listWorkspaceFiles` 是"取前 N 个文件"的索引快照，
 * 遍历到上限就停——大仓库里靠后的目录根本不在结果里，客户端再怎么过滤也
 * 找不到那些文件（实机复现：`@` 输入文件名无结果）。
 * ZCode 同样在服务端建索引并搜索（`fileService.searchWorkspaceFiles`），
 * 客户端只负责展示与键盘导航。
 *
 * `truncated` 表示索引本身没覆盖全部文件（超过 `maxFiles`），不是"结果被截断"。
 */
export interface WorkspaceFileSearchResult {
  /** 相对 workspace 根，按相关度降序。 */
  files: string[];
  truncated: boolean;
}

/** ZCode `WORKSPACE_FILE_SEARCH_DISPLAY_CAP`：结果集的安全上限。 */
export const WORKSPACE_FILE_SEARCH_DISPLAY_CAP = 1_000;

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

/**
 * 一轮写入的文件 checkpoint（ZCode `CheckpointCreated` 的持久化形态）。
 *
 * `beforeContent` 是撤销的依据；新建文件为 null，撤销时删除该文件。
 * 只记录 Read/Write/Edit 工具，不记录 Bash 对文件的间接修改——shell 命令
 * 无法可靠还原，ZCode 的 file-rewind 同样把 bash 改动排除在 `canApply` 之外。
 */
export interface TurnFileCheckpoint {
  relativePath: string;
  beforeContent: string | null;
  afterContent: string | null;
  additions: number;
  deletions: number;
  /** 同一轮内的写入顺序；撤销按逆序回放。 */
  sequence: number;
}

/**
 * 文件变更明细行（照 ZCode `ZCodePersistedFileChange.snapshots` 的行级投影）。
 *
 * 只在卡片展开时按需下发；`beforeContent/afterContent` 是点开 diff 的唯一
 * 数据源（新建文件 before 为 null）。正文走专用查询而不是塞进快照，
 * 历史轮次的全文不会随每一帧重复传输。
 */
export interface TurnFileChangeItem {
  uncertain?: boolean;
  rewindState?: "pending" | "restored" | "needsReview";
  relativePath: string;
  additions: number;
  deletions: number;
  /** 本轮写入前全文；新建文件为 null。 */
  beforeContent: string | null;
  /** 本轮写入后全文；删文件时为 null（Vela 当前不产出删文件 checkpoint）。 */
  afterContent: string | null;
}

/** 撤销预检：safe 可还原，unsafe 带机器可判的原因。 */
export interface TurnFileRewindPreview {
  items: TurnFileChangeItem[];
  restored?: TurnFileChangeItem[];
  unsafe: {
    relativePath: string;
    reason: "externalModified" | "fileMissing" | "uncertainWrite";
  }[];
  canApply: boolean;
}
