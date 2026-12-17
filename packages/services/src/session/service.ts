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
import type { ISessionService } from "#src/session/contract.js";
import type { SessionRepository } from "#src/session-repository.js";
import { logEpochOf, projectDisplayRow } from "#src/session-snapshot.js";

/**
 * SessionService 实现。
 *
 * 删除分两级（照 ZCode）：`remove` 是软删除（列表不可见，行保留），
 * `permanentlyDelete` 只删已归档会话且必须带预检返回的 revision。
 * 两者都必须先确认会话没有在跑：删除运行中的会话会让正在执行的 turn
 * 在写行时撞上外键约束，表现为一个"删除会话偶发报错"的不可复现故障。
 * 运行时清理（订阅、已读状态、权限记忆）通过窄接口注入，
 * 服务层不引用 SessionRuntime 具体实现。
 */
export interface SessionRuntimeControl {
  isRunning(sessionId: string): boolean;
  hasActiveWork(sessionId: string): boolean;
  forgetSession(sessionId: string): void;
  refreshContext?(sessionId: string): void;
  fileChangesFor(sessionId: string, turnId: string): TurnFileChangeItem[];
  previewFileRewind(
    sessionId: string,
    turnId: string,
  ): Promise<TurnFileRewindPreview>;
  rewindFiles(
    sessionId: string,
    turnId: string,
    resume?: boolean,
  ): Promise<TurnFileRewindPreview & { applied: boolean }>;
}

export class SessionService implements ISessionService {
  constructor(
    private readonly sessions: SessionRepository,
    private readonly runtime?: SessionRuntimeControl,
  ) {}

  async list(input: {
    projectId?: string;
    includeArchived?: boolean;
  }): Promise<Session[]> {
    return this.sessions.list(input);
  }

  async create(input: {
    projectId: string;
    title?: string;
    model?: ModelSelection | null;
  }): Promise<Session> {
    return this.sessions.create({
      projectId: input.projectId,
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.model !== undefined ? { model: input.model } : {}),
    });
  }

  async patch(input: {
    sessionId: string;
    title?: string;
    archived?: boolean;
    pinned?: boolean;
    model?: ModelSelection | null;
    permissionMode?: SessionPermissionMode;
    unread?: boolean;
  }): Promise<Session> {
    if (input.archived && this.runtime?.hasActiveWork(input.sessionId)) throw new Error("session.active-work");
    const saved = this.sessions.patch(input.sessionId, {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.archived !== undefined ? { archived: input.archived } : {}),
      ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
      ...(input.model !== undefined ? { model: input.model } : {}),
      ...(input.permissionMode !== undefined
        ? { permissionMode: input.permissionMode }
        : {}),
      ...(input.unread !== undefined ? { unread: input.unread } : {}),
    });
    if (input.model !== undefined) this.runtime?.refreshContext?.(input.sessionId);
    return saved;
  }

  async remove(input: { sessionId: string }): Promise<{ ok: true }> {
    if (this.runtime?.hasActiveWork(input.sessionId)) {
      throw new Error("session.active-work");
    }
    this.sessions.remove(input.sessionId);
    this.runtime?.forgetSession(input.sessionId);
    return { ok: true };
  }

  async previewDeletion(input: {
    sessionId: string;
  }): Promise<SessionDeletionPreview> {
    const session = this.sessions.findById(input.sessionId);
    const seq = this.sessions.currentSeq(input.sessionId);
    if (!session) {
      // ZCode 同款：预检不抛"不存在"，用 blockedReason 让确认框逐项展示原因。
      return {
        sessionId: input.sessionId,
        revision: String(seq),
        rowCount: 0,
        blockedReason: "not-found",
      };
    }
    if (!session.archived) {
      return {
        sessionId: session.id,
        revision: String(seq),
        rowCount: this.sessions.countRows(session.id),
        blockedReason: "not-archived",
      };
    }
    if (this.runtime?.hasActiveWork(session.id)) {
      return {
        sessionId: session.id,
        revision: String(seq),
        rowCount: this.sessions.countRows(session.id),
        blockedReason: "running",
      };
    }
    return {
      sessionId: session.id,
      revision: String(seq),
      rowCount: this.sessions.countRows(session.id),
    };
  }

  async permanentlyDelete(input: {
    sessionId: string;
    revision: string;
    operationId: string;
  }): Promise<{ ok: true }> {
    // 参数前置校验同步抛；内容版本不一致走 session.changed（purge 事务内复验）。
    if (!input.revision.trim() || !input.operationId.trim()) {
      throw new Error("session.invalid-deletion-request");
    }
    const expectedSeq = Number(input.revision);
    if (!Number.isSafeInteger(expectedSeq) || expectedSeq < 0) {
      throw new Error("session.changed");
    }
    if (this.runtime?.hasActiveWork(input.sessionId)) {
      throw new Error("session.active-work");
    }
    this.sessions.purge(input.sessionId, expectedSeq);
    this.runtime?.forgetSession(input.sessionId);
    return { ok: true };
  }

  async rows(input: { sessionId: string }): Promise<ConversationRow[]> {
    return this.sessions.readDisplayRows(input.sessionId).map(projectDisplayRow);
  }

  async rowsRange(input: RowsRangeQuery): Promise<RowsRangeResult> {
    const session = this.sessions.findById(input.sessionId);
    if (!session) throw new Error("session.not-found");

    const page = this.sessions.readRowsRange(input.sessionId, {
      ...(input.beforeRowId !== undefined
        ? { beforeRowId: input.beforeRowId }
        : {}),
      limit: input.limit,
    });
    // Vela 只有一条帧流：atSeq 与 atRevision 同源。客户端用 atLogEpoch 判定
    // 这一页和当前快照是否来自同一代行日志，跨代数据不能拼接。
    const seq = this.sessions.currentSeq(input.sessionId);
    return {
      rows: page.rows.map(projectDisplayRow),
      atSeq: seq,
      atRevision: seq,
      atLogEpoch: logEpochOf(session),
      hasMore: page.hasMore,
    };
  }

  async fileChanges(input: {
    sessionId: string;
    turnId: string;
  }): Promise<TurnFileChangeItem[]> {
    if (!this.runtime) throw new Error("fileChanges.unsupported");
    return this.runtime.fileChangesFor(input.sessionId, input.turnId);
  }

  async previewFileRewind(input: {
    sessionId: string;
    turnId: string;
  }): Promise<TurnFileRewindPreview> {
    if (!this.runtime) throw new Error("fileChanges.unsupported");
    return this.runtime.previewFileRewind(input.sessionId, input.turnId);
  }

  async rewindFiles(input: {
    sessionId: string;
    turnId: string;
    resume?: boolean;
  }): Promise<TurnFileRewindPreview & { applied: boolean }> {
    if (!this.runtime) throw new Error("fileChanges.unsupported");
    // 运行中拒绝：ZCode `availability.rewindFiles` 同样要求没有 active work，
    // 否则回写会与正在执行的 Write/Edit 互相覆盖。
    if (this.runtime.hasActiveWork(input.sessionId))
      throw new Error("session.busy");
    return this.runtime.rewindFiles(input.sessionId, input.turnId, input.resume);
  }

  onDynamicSessionChanged(params: {
    projectId?: string;
  }): Event<SessionChange> {
    const projectId = params.projectId;
    return (listener) =>
      this.sessions.onDidChange((change) => {
        // 归档会话仍要推给客户端：它需要从列表里移除，而不是"看起来没变化"。
        const changedProjectId =
          change.kind === "removed"
            ? change.projectId
            : change.session.projectId;
        if (projectId !== undefined && changedProjectId !== projectId) return;
        listener(change);
      });
  }
}
