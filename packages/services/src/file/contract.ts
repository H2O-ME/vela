import {
  ServiceChannels,
  type FileEntry,
  type FileImageSlice,
  type FileMediaPreview,
  type FileTextSlice,
  type FileTreeChange,
  type WorkspaceFileList,
  type WorkspaceFileSearchResult,
} from "@vela/shared";
import type { Event } from "@vela/rpc";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * 文件服务契约。
 *
 * 方法形状对齐 ZCode `packages/services/src/file/file.ts`：
 * `readdir` 一次只读一个目录（文件树按需展开），`readTextFile` 按 offset/length
 * 返回有界切片，二进制与截断状态由结果字段表达——两者都不抛"文件太大"错误。
 *
 * 路径形态是有意的偏离：ZCode 的 Host 按窗口 attachment 授权，可以收绝对路径；
 * Vela 只有一个本地 workspace，契约统一收 `rootPath` + `relativePath`，
 * 服务端 `resolveInside` 拒绝任何逃出项目根的路径。这样即使 renderer 被注入，
 * 也读不到项目外的文件（ZCode 依赖的是 Host 侧 attachment 作用域，Vela 没有那层）。
 */
export interface IFileService {
  /** 读取单个目录（不递归）；目录在前，同类按名称排序。 */
  readdir(input: {
    rootPath: string;
    relativePath: string;
    /** 默认 false；文件树需要展示 .gitignore / .env 等项目文件，显式传 true。 */
    includeHidden?: boolean;
  }): Promise<FileEntry[]>;

  /** 读取文本切片；默认 256KB 上限，见 `FILE_TEXT_READ_LIMITS`。 */
  readTextFile(input: {
    rootPath: string;
    relativePath: string;
    offset?: number;
    length?: number;
  }): Promise<FileTextSlice>;

  /**
   * 读取图片预览（base64 + 扩展名推断的 media type，见 `FILE_IMAGE_READ_LIMITS`）。
   *
   * media type 由服务端按扩展名推断，调用方不必再传；超过上限时 `dataBase64`
   * 为空串且 `truncated = true`，与 readTextFile 一样用结果字段降级、不抛错。
   */
  readImagePreview(input: {
    rootPath: string;
    relativePath: string;
  }): Promise<FileImageSlice>;

  /**
   * 读取媒体预览（音频 / 视频的 base64，见 `FILE_MEDIA_READ_LIMITS`）。
   *
   * ZCode 同名方法在超限时直接抛错；Vela 与本契约其它读取方法保持一致，
   * 用结果字段降级（`truncated = true` 且 `dataBase64` 为空串），调用方不必
   * 区分"文件太大"与"读取失败"两种错误路径。
   */
  readMediaPreview(input: {
    rootPath: string;
    relativePath: string;
    maxBytes?: number;
  }): Promise<FileMediaPreview>;

  /**
   * 递归列出 workspace 内的全部文件（相对路径，供 composer 的 @ 文件引用）。
   *
   * 一次返回整份索引：ZCode 的列式打包 + 分块拉取是为多 GB 仓库与远程 RPC
   * 长任务设计的，Vela 单机 workspace 用简单数组足够；规模上限见
   * `WORKSPACE_FILE_LIST_LIMITS`，超出时 `truncated = true`。
   */
  listWorkspaceFiles(input: {
    rootPath: string;
    limit?: number;
  }): Promise<WorkspaceFileList>;

  /**
   * 在 workspace 文件索引里搜索（composer `@` 引用的数据源）。
   *
   * 与 `listWorkspaceFiles` 的分工（对齐 ZCode
   * `fileService.searchWorkspaceFiles`）：
   * - `listWorkspaceFiles` 是"取前 N 条"的快照，给文件树顶部搜索这类只需要
   *   粗略样本的场景；
   * - 本方法建的是**全量索引**（上限 `maxFiles`）并在服务端打分，因此大仓库里
   *   靠后的目录也能被搜到。`@` 面板必须用这个，否则用户会反复踩
   *   "文件确实存在但搜不到"的坑。
   *
   * `refresh: true` 丢弃缓存重建索引（文件系统变化后用）。
   */
  searchWorkspaceFiles(input: {
    rootPath: string;
    query: string;
    limit?: number;
    refresh?: boolean;
  }): Promise<WorkspaceFileSearchResult>;

  /**
   * 文件树变更事件（ZCode `WorkspaceFileTree` 的 watcher）。
   *
   * 订阅时 Host 才为该 root 启动 `fs.watch(recursive)`；250ms 合并窗口，
   * 事件只表示"这些路径变了"，目录内容仍由客户端按需 `readdir`。
   */
  onDynamicFileTreeChanged(params: { rootPath: string }): Event<FileTreeChange>;
}

export const IFileService = createServiceDescriptor<IFileService>(
  ServiceChannels.File,
);
