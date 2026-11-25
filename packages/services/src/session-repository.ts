import type { DatabaseSync } from "node:sqlite";
import type { VelaDb } from "@vela/db";
import {
  createId,
  nowMs,
  type ConversationRow,
  type ModelSelection,
  type Session,
  type SessionCreateInput,
  type SessionStatus,
} from "@vela/shared";
import { readRow, readRows } from "./sqlite-util.js";

/**
 * 会话仓储。
 *
 * `seq` 是增量协议的序号：每次该会话产生新行或状态变化都 +1，
 * 客户端据此判断自己收到的增量是否连续。放在 sessions 表上而不是单独计数表，
 * 是因为它天然与"会话当前状态"同生共死——删会话就该删序号。
 */

export interface SessionRowRecord {
  sessionId: string;
  rowId: number;
  turnId: string;
  kind: string;
  payload: string;
  createdAt: number;
}

export class SessionRepository {
  constructor(
    private readonly db: VelaDb,
    private readonly sqlite: DatabaseSync,
  ) {}

  list(query: { projectId?: string; includeArchived?: boolean }): Session[] {
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (query.projectId) {
      clauses.push("project_id = ?");
      params.push(query.projectId);
    }
    if (!query.includeArchived) {
      clauses.push("archived = 0");
    }

    const where = clauses.length > 0 ? " WHERE " + clauses.join(" AND ") : "";
    const rows = readRows<SessionDbRow>(
      this.sqlite,
      "SELECT * FROM sessions" + where + " ORDER BY updated_at DESC",
      ...params,
    );

    return rows.map(toSession);
  }

  findById(sessionId: string): Session | null {
    const row = readRow<SessionDbRow>(
      this.sqlite,
      "SELECT * FROM sessions WHERE id = ?",
      sessionId,
    );
    return row ? toSession(row) : null;
  }

  create(input: SessionCreateInput): Session {
    const project = readRow<{ id: string }>(
      this.sqlite,
      "SELECT id FROM projects WHERE id = ? AND deleted_at IS NULL",
      input.projectId,
    );
    if (!project) throw new Error("project.not-found");

    const now = nowMs();
    const session: Session = {
      id: createId("ses"),
      projectId: input.projectId,
      title: input.title ?? "New session",
      titleLocked: false,
      status: "idle",
      model: input.model ?? null,
      archived: false,
      createdAt: now,
      updatedAt: now,
    };

    this.sqlite
      .prepare(
        "INSERT INTO sessions (id, project_id, title, title_locked, status, provider_id, model_id, archived, seq, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
      )
      .run(
        session.id,
        session.projectId,
        session.title,
        session.titleLocked ? 1 : 0,
        session.status,
        session.model?.providerId ?? null,
        session.model?.modelId ?? null,
        session.archived ? 1 : 0,
        0,
        session.createdAt,
        session.updatedAt,
      );

    return session;
  }

  patch(
    sessionId: string,
    patch: { title?: string; archived?: boolean; model?: ModelSelection | null },
  ): Session {
    const current = this.findById(sessionId);
    if (!current) throw new Error("session.not-found");

    const title = patch.title ?? current.title;
    // 用户手动改过标题后，后续不再用首条输入自动覆盖。
    const titleLocked = patch.title !== undefined ? true : current.titleLocked;
    const archived = patch.archived ?? current.archived;
    const model = patch.model !== undefined ? patch.model : current.model;
    const updatedAt = nowMs();

    this.sqlite
      .prepare(
        "UPDATE sessions SET title = ?, title_locked = ?, archived = ?, provider_id = ?, model_id = ?, updated_at = ? WHERE id = ?",
      )
      .run(
        title,
        titleLocked ? 1 : 0,
        archived ? 1 : 0,
        model?.providerId ?? null,
        model?.modelId ?? null,
        updatedAt,
        sessionId,
      );

    return { ...current, title, titleLocked, archived, model, updatedAt };
  }

  setStatus(sessionId: string, status: SessionStatus): void {
    this.sqlite
      .prepare("UPDATE sessions SET status = ?, updated_at = ? WHERE id = ?")
      .run(status, nowMs(), sessionId);
  }

  remove(sessionId: string): void {
    this.sqlite.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);
  }

  /**
   * 分配下一个行号并推进会话序号。
   *
   * 用 MAX(row_id)+1 而不是自增列：行号的语义是"会话内的位置"，
   * 复合主键 (session_id, row_id) 下自增列无法保证会话内连续，
   * 而连续性正是 delta 协议判断"有没有漏行"的依据。
   */
  allocateRowId(sessionId: string): number {
    const row = readRow<{ max_row: number }>(
      this.sqlite,
      "SELECT COALESCE(MAX(row_id), 0) AS max_row FROM rows WHERE session_id = ?",
      sessionId,
    );
    const nextRowId = (row?.max_row ?? 0) + 1;
    this.bumpSeq(sessionId);
    return nextRowId;
  }

  appendRow(sessionId: string, row: ConversationRow): number {
    this.sqlite
      .prepare(
        "INSERT INTO rows (session_id, row_id, turn_id, kind, payload, created_at) VALUES (?,?,?,?,?,?)",
      )
      .run(
        sessionId,
        row.rowId,
        row.turnId,
        row.kind,
        JSON.stringify(row),
        row.createdAt,
      );
    return this.currentSeq(sessionId);
  }

  /**
   * 更新已有行。
   *
   * 行的结构变化（例如工具调用从 running 变 success）走整行替换，
   * 而不是字段级 patch：调用方不必知道 payload 里有哪些字段，
   * 也就不可能出现"只更新了一半"的中间态。
   */
  replaceRow(sessionId: string, row: ConversationRow): number {
    this.sqlite
      .prepare("UPDATE rows SET payload = ?, created_at = ? WHERE session_id = ? AND row_id = ?")
      .run(JSON.stringify(row), row.createdAt, sessionId, row.rowId);
    this.bumpSeq(sessionId);
    return this.currentSeq(sessionId);
  }

  readRows(sessionId: string): ConversationRow[] {
    const rows = readRows<{ payload: string }>(
      this.sqlite,
      "SELECT payload FROM rows WHERE session_id = ? ORDER BY row_id ASC",
      sessionId,
    );
    return rows.map((row) => JSON.parse(row.payload) as ConversationRow);
  }

  currentSeq(sessionId: string): number {
    const row = readRow<{ seq: number }>(
      this.sqlite,
      "SELECT seq FROM sessions WHERE id = ?",
      sessionId,
    );
    return row?.seq ?? 0;
  }

  bumpSeq(sessionId: string): void {
    this.sqlite.prepare("UPDATE sessions SET seq = seq + 1 WHERE id = ?").run(sessionId);
  }
}

interface SessionDbRow {
  id: string;
  project_id: string;
  title: string;
  title_locked: number;
  status: string;
  provider_id: string | null;
  model_id: string | null;
  archived: number;
  seq: number;
  created_at: number;
  updated_at: number;
}

function toSession(row: SessionDbRow): Session {
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    titleLocked: row.title_locked === 1,
    status: row.status as SessionStatus,
    model:
      row.provider_id && row.model_id
        ? { providerId: row.provider_id, modelId: row.model_id }
        : null,
    archived: row.archived === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
