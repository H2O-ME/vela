import type { ConversationRow, Session, SessionPermissionMode } from "@vela/shared";
import type { ISessionService } from "#src/session/contract.js";
import type { SessionRepository } from "#src/session-repository.js";

/**
 * SessionService 实现。
 *
 * `remove` 必须先确认会话没有在跑：删除运行中的会话会让正在执行的 turn
 * 在写行时撞上外键约束，表现为一个"删除会话偶发报错"的不可复现故障。
 * 运行时清理（订阅、已读状态、权限记忆）通过窄接口注入，
 * 服务层不引用 SessionRuntime 具体实现。
 */
export interface SessionRuntimeControl {
  isRunning(sessionId: string): boolean;
  forgetSession(sessionId: string): void;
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
    model?: { providerId: string; modelId: string } | null;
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
    model?: { providerId: string; modelId: string } | null;
    permissionMode?: SessionPermissionMode;
  }): Promise<Session> {
    return this.sessions.patch(input.sessionId, {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.archived !== undefined ? { archived: input.archived } : {}),
      ...(input.model !== undefined ? { model: input.model } : {}),
      ...(input.permissionMode !== undefined
        ? { permissionMode: input.permissionMode }
        : {}),
    });
  }

  async remove(input: { sessionId: string }): Promise<{ ok: true }> {
    if (this.runtime?.isRunning(input.sessionId)) {
      throw new Error("session.busy");
    }
    this.sessions.remove(input.sessionId);
    this.runtime?.forgetSession(input.sessionId);
    return { ok: true };
  }

  async rows(input: { sessionId: string }): Promise<ConversationRow[]> {
    return this.sessions.readRows(input.sessionId);
  }
}
