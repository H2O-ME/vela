import { ServiceChannels } from "@vela/shared";
import type {
  ConversationRow,
  ModelSelection,
  RowsRangeQuery,
  RowsRangeResult,
  Session,
  SessionChange,
  SessionDeletionPreview,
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
    /**
     * 完整模型选择（含 `options.reasoningLevel`）。
     *
     * 曾经只声明 `{ providerId, modelId }`：协议 schema 与仓储都支持档位，
     * 但服务层类型把 options 抹掉了，UI 传入的档位在 RPC 边界就被丢弃，
     * 新会话首帧没有档位（ZCode 的 `modelSelectionSchema` 含 options）。
     */
    model?: ModelSelection | null;
  }): Promise<Session>;
  patch(input: {
    sessionId: string;
    title?: string;
    archived?: boolean;
    pinned?: boolean;
    model?: ModelSelection | null;
    /** 权限轴三档（ZCode `ZCODE_AGENT_MODE_OPTIONS` 的 build/guarded/yolo）。 */
    permissionMode?: SessionPermissionMode;
    /** true = 标记未读；false = 打开后清除。 */
    unread?: boolean;
  }): Promise<Session>;
  /**
   * 删除会话：软删除（ZCode `deleteTask` 的"列表不可见"），行与历史保留。
   * 永久删除只走 `permanentlyDelete`（归档管理，带预检与 revision 校验）。
   */
  remove(input: { sessionId: string }): Promise<{ ok: true }>;
  /**
   * 永久删除预检（ZCode `previewArchivedTaskDeletion` 的 Vela 子集）。
   *
   * 未归档 / 运行中 / 不存在时不抛错，用 `blockedReason` 表达（ZCode 同款）；
   * ZCode 预检还带分叉 / 附件引用清单（tasks-index 服务），Vela 没有那些
   * 数据源，只返回将删除的行数与内容版本 `revision`。
   */
  previewDeletion(input: {
    sessionId: string;
  }): Promise<SessionDeletionPreview>;
  /**
   * 永久删除（ZCode `permanentlyDeleteArchivedTask`）：只删已归档会话，
   * `revision` 必须等于预检返回值——预检后会话再有变化就拒绝
   * （`session.changed`）。`operationId` 照 ZCode 契约要求非空并透传
   * （Vela 单窗口无操作账本，不做重试去重，偏离点见 AGENTS.md）。
   */
  permanentlyDelete(input: {
    sessionId: string;
    revision: string;
    operationId: string;
  }): Promise<{ ok: true }>;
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
    resume?: boolean;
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
