import type { ConversationRow, Session } from "@vela/shared";
import type { ISessionService } from "#src/session/contract.js";
import type { SessionRepository } from "#src/session-repository.js";

/**
 * SessionService 实现。
 *
 * `remove` 在 Host 侧会先取消运行中的 turn，再删行：顺序不能反——
 * 先删数据会让正在执行的 turn 在写行时外键失败，表现为一个
 * 无法复现的"删除会话偶发报错"。
 */
export class SessionService implements ISessionService {
  constructor(private readonly sessions: SessionRepository) {}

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
  }): Promise<Session> {
    return this.sessions.patch(input.sessionId, {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.archived !== undefined ? { archived: input.archived } : {}),
      ...(input.model !== undefined ? { model: input.model } : {}),
    });
  }

  async remove(input: { sessionId: string }): Promise<{ ok: true }> {
    this.sessions.remove(input.sessionId);
    return { ok: true };
  }

  async rows(input: { sessionId: string }): Promise<ConversationRow[]> {
    return this.sessions.readRows(input.sessionId);
  }
}
