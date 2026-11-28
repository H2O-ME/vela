import { ServiceChannels } from "@vela/shared";
import type {
  ConversationRow,
  RowsRangeQuery,
  RowsRangeResult,
  Session,
  SessionChange,
  SessionPermissionMode,
  TurnFileChangeItem,
  TurnFileRewindPreview,
} from "@vela/shared";
import type { Event } from "@vela/rpc";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * 会话服务契约。
 *
 * 布局照 ZCode：interface 与同名 const 同文件。
 */
export interface ISessionService {
  list(input: {
    projectId?: string;
    includeArchived?: boolean;
  }): Promise<Session[]>;
  create(input: {
    projectId: string;
    title?: string;
    model?: { providerId: string; modelId: string } | null;
  }): Promise<Session>;
  patch(input: {
    sessionId: string;
    title?: string;
    archived?: boolean;
    model?: { providerId: string; modelId: string } | null;
    /** 权限轴三档（ZCode `ZCODE_AGENT_MODE_OPTIONS` 的 build/guarded/yolo）。 */
    permissionMode?: SessionPermissionMode;
    /** true = 标记未读；false = 打开后清除。 */
    unread?: boolean;
  }): Promise<Session>;
  remove(input: { sessionId: string }): Promise<{ ok: true }>;
  /** 全量行列表：首屏与 resync 都走这里。 */
  rows(input: { sessionId: string }): Promise<ConversationRow[]>;
  /**
   * 游标制历史分页（ZCode `rows/range`）：取 `rowId < beforeRowId` 的一页，
   * 升序返回。缺省 `beforeRowId` = 从尾部向前。只读、无状态、可安全重发。
   */
  rowsRange(input: RowsRangeQuery): Promise<RowsRangeResult>;
  /**
   * 一轮的文件变更明细（ZCode `conversation/fileChanges`）。
   *
   * 只在卡片展开时调用：逐文件路径与行数不进快照，header 上只有聚合值。
   */
  fileChanges(input: {
    sessionId: string;
    turnId: string;
  }): Promise<TurnFileChangeItem[]>;
  /** 撤销预检（ZCode `fileRewindPreview`）：证明磁盘内容仍是本轮写出的那份。 */
  previewFileRewind(input: {
    sessionId: string;
    turnId: string;
  }): Promise<TurnFileRewindPreview>;
  /** 按 checkpoint 回写（ZCode `applyFileRewind` 命令）；运行中拒绝。 */
  rewindFiles(input: {
    sessionId: string;
    turnId: string;
  }): Promise<TurnFileRewindPreview & { applied: boolean }>;
  /**
   * 会话列表变更（新建 / 重命名 / 阶段变化 / 归档 / 删除）。
   *
   * ZCode 的侧栏列表由 window-controller 帧驱动；Vela 没有那一层，
   * 会话仓储就是列表权威，因此用服务动态事件把同一事实推给客户端。
   * `projectId` 可选：只关心某个项目时由服务端过滤。
   */
  onDynamicSessionChanged(params: { projectId?: string }): Event<SessionChange>;
}

export const ISessionService = createServiceDescriptor<ISessionService>(
  ServiceChannels.Session,
);
