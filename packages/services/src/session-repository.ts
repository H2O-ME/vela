import type { DatabaseSync } from "node:sqlite";
import type { VelaDb } from "@vela/db";
import {
  createId,
  isSessionEnded,
  nowMs,
  type ModelSelection,
  type Session,
  type SessionCreateInput,
  type SessionErrorInfo,
  type SessionMetaState,
  type SessionPermissionMode,
  type SessionPhase,
  type WireConversationRow,
} from "@vela/shared";
import { readRow, readRows } from "./sqlite-util.js";

/**
 * 会话仓储。
 *
 * `seq` 是增量协议的序号：每次该会话产生新行或状态变化都 +1，
 * 客户端据此判断自己收到的增量是否连续。放在 sessions 表上而不是单独计数表，
 * 是因为它天然与"会话当前状态"同生共死——删会话就该删序号。
 *
 * 持久化的状态字段是 `phase`（ZCode 的 `sessionPhaseSchema`），
 * 不是旧的扁平 `idle/running/waiting_approval`：等待授权属于
 * `pendingInteractions`，不是阶段。库里的列名仍是 `status`（迁移只追加，
 * 改列名没有收益），值域已由 0002 迁移对齐。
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
      // 标题允许为空：ZCode 的会话在生成标题前就是空串，展示层回退到
      // `taskList.untitled`（"新任务"）。写死英文默认值会把它永久带进侧栏。
      title: input.title ?? "",
      // 用户显式给了标题 → custom；否则 default，首条输入可以生成标题。
      titleSource: input.title !== undefined ? "custom" : "default",
      phase: "draft",
      sessionEnded: false,
      model: input.model ?? null,
      permissionMode: "build",
      archived: false,
      createdAt: now,
      updatedAt: now,
    };

    this.sqlite
      .prepare(
        "INSERT INTO sessions (id, project_id, title, title_locked, title_source, status, provider_id, model_id, archived, seq, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
      )
      .run(
        session.id,
        session.projectId,
        session.title,
        session.titleSource === "custom" ? 1 : 0,
        session.titleSource,
        session.phase,
        session.model?.providerId ?? null,
        session.model?.modelId ?? null,
        session.archived ? 1 : 0,
        0,
        session.createdAt,
        session.updatedAt,
      );

    return session;
  }

  /**
   * 自动标题（首条输入派生）。
   *
   * 照 ZCode `titleSource`：
   * - 只覆盖 `default`（未命名）的会话，生成后置为 `generated`；
   * - 用户显式重命名（`custom`）永不被覆盖。
   *
   * 曾经复用 `patch()`，导致系统生成的标题也被标记为用户锁定，
   * 之后再也无法更新——布尔 `titleLocked` 无法区分"谁写的标题"。
   */
  setAutoTitle(sessionId: string, title: string): void {
    this.sqlite
      .prepare(
        "UPDATE sessions SET title = ?, title_source = 'generated', updated_at = ? WHERE id = ? AND title_source = 'default'",
      )
      .run(title, nowMs(), sessionId);
  }

  patch(
    sessionId: string,
    patch: {
      title?: string;
      archived?: boolean;
      model?: ModelSelection | null;
      permissionMode?: SessionPermissionMode;
    },
  ): Session {
    const current = this.findById(sessionId);
    if (!current) throw new Error("session.not-found");

    const title = patch.title ?? current.title;
    // 用户手动改过标题后，后续不再用首条输入自动覆盖。
    const titleSource: SessionMetaState["titleSource"] =
      patch.title !== undefined ? "custom" : current.titleSource;
    const archived = patch.archived ?? current.archived;
    const model = patch.model !== undefined ? patch.model : current.model;
    const permissionMode = patch.permissionMode ?? current.permissionMode;
    // 模型与权限模式是会话设置，不是"用户又做了一件事"：沿用旧时间戳，
    // 否则切一次模型就会把侧栏任务顶到最上面（updatedAt 同时是列表排序键）。
    const updatedAt =
      patch.title !== undefined || patch.archived !== undefined ? nowMs() : current.updatedAt;

    this.sqlite
      .prepare(
        "UPDATE sessions SET title = ?, title_locked = ?, title_source = ?, archived = ?, provider_id = ?, model_id = ?, permission_mode = ?, updated_at = ? WHERE id = ?",
      )
      .run(
        title,
        titleSource === "custom" ? 1 : 0,
        titleSource,
        archived ? 1 : 0,
        model?.providerId ?? null,
        model?.modelId ?? null,
        permissionMode,
        updatedAt,
        sessionId,
      );

    return { ...current, title, titleSource, archived, model, permissionMode, updatedAt };
  }

  /**
   * 写入会话阶段，可选同时写入/清除 lastError。
   *
   * `lastError === undefined` 表示"不动错误"——运行开始时要清空（传 null），
   * 单纯推进阶段（running → completedSuccess）时也要清空；
   * 只有失败路径才写入对象。分开表达是为了避免"改状态顺手清了错误"
   * 或"状态清了错误还挂着"这两种相反的事故。
   */
  setPhase(
    sessionId: string,
    phase: SessionPhase,
    lastError?: SessionErrorInfo | null,
  ): void {
    if (lastError === undefined) {
      this.sqlite
        .prepare("UPDATE sessions SET status = ?, updated_at = ? WHERE id = ?")
        .run(phase, nowMs(), sessionId);
      return;
    }
    this.sqlite
      .prepare("UPDATE sessions SET status = ?, last_error = ?, updated_at = ? WHERE id = ?")
      .run(phase, lastError === null ? null : JSON.stringify(lastError), nowMs(), sessionId);
  }

  readLastError(sessionId: string): SessionErrorInfo | null {
    const row = readRow<{ last_error: string | null }>(
      this.sqlite,
      "SELECT last_error FROM sessions WHERE id = ?",
      sessionId,
    );
    if (!row?.last_error) return null;
    try {
      return JSON.parse(row.last_error) as SessionErrorInfo;
    } catch {
      // 坏数据等同于没有错误信息：不让一行解析失败拖垮整份快照。
      return null;
    }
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

  appendRow(sessionId: string, row: WireConversationRow): number {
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
  replaceRow(sessionId: string, row: WireConversationRow): number {
    this.sqlite
      .prepare("UPDATE rows SET payload = ?, created_at = ? WHERE session_id = ? AND row_id = ?")
      .run(JSON.stringify(row), row.createdAt, sessionId, row.rowId);
    this.bumpSeq(sessionId);
    return this.currentSeq(sessionId);
  }

  /**
   * 读取全部行。
   *
   * 返回 wire 行：库里可能有旧版本写入的、已删除的行类型（turnDivider/notice），
   * 逐行降级发生在消费端（`displayConversationRowSchema`），仓储不做类型校验——
   * 在存储边界吞掉读不懂的行，历史会静默丢失。
   */
  readRows(sessionId: string): WireConversationRow[] {
    const rows = readRows<{ payload: string }>(
      this.sqlite,
      "SELECT payload FROM rows WHERE session_id = ? ORDER BY row_id ASC",
      sessionId,
    );
    return rows.map((row) => JSON.parse(row.payload) as WireConversationRow);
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

  /**
   * 启动时收口上次进程留下的"运行中"状态。
   *
   * Host 崩溃/被强杀时来不及写终态，数据库里会永久停在 running/prewarming。
   * 不重置的话，界面会把一个其实没在跑的会话显示成"正在执行"，
   * 而且再发消息会一直撞 session.busy。
   *
   * 终态照 ZCode 用 `completedInterrupted`：用户需要知道上一轮没有正常结束。
   */
  resetInterruptedStatuses(): number {
    const result = this.sqlite
      .prepare(
        "UPDATE sessions SET status = 'completedInterrupted', updated_at = ? WHERE status IN ('running','prewarming')",
      )
      .run(nowMs());
    return Number(result.changes);
  }
}

interface SessionDbRow {
  id: string;
  project_id: string;
  title: string;
  title_source: string;
  status: string;
  provider_id: string | null;
  model_id: string | null;
  permission_mode: string;
  archived: number;
  seq: number;
  created_at: number;
  updated_at: number;
}

function toSession(row: SessionDbRow): Session {
  const phase = row.status as SessionPhase;
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    titleSource: row.title_source as SessionMetaState["titleSource"],
    phase,
    sessionEnded: isSessionEnded(phase),
    model:
      row.provider_id && row.model_id
        ? { providerId: row.provider_id, modelId: row.model_id }
        : null,
    permissionMode: row.permission_mode as SessionPermissionMode,
    archived: row.archived === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
