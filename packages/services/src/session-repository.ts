import type { DatabaseSync } from "node:sqlite";
import type { VelaDb } from "@vela/db";
import {
  createId,
  displayConversationRowSchema,
  isSessionEnded,
  nowMs,
  type ConversationRow,
  type ModelSelection,
  type Session,
  type SessionChange,
  type SessionCreateInput,
  type SessionErrorInfo,
  type SessionMetaState,
  type SessionPermissionMode,
  type SessionPhase,
  type WireConversationRow,
} from "@vela/shared";
import { Emitter, type Event } from "@vela/rpc";
import { readRow, readRows, transaction } from "./sqlite-util.js";
import { TurnFileCheckpointRepository } from "./turn-file-checkpoint-repository.js";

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
  /**
   * 会话列表变更事件（新建 / 重命名 / 阶段变化 / 归档 / 删除）。
   *
   * 放在仓储而不是服务：`SessionRuntime` 直接写库（自动标题、phase），
   * 如果事件只挂在 SessionService 上，这些最需要推送的变化反而漏掉。
   */
  private readonly changes = new Emitter<SessionChange>();
  /** 文件 checkpoint 独立仓储；会话行与它的读写节奏完全不同（见该文件头）。 */
  readonly fileCheckpoints: TurnFileCheckpointRepository;

  constructor(
    private readonly db: VelaDb,
    private readonly sqlite: DatabaseSync,
  ) {
    this.fileCheckpoints = new TurnFileCheckpointRepository(sqlite);
  }

  readonly onDidChange: Event<SessionChange> = (listener) =>
    this.changes.event(listener);

  private emitUpserted(sessionId: string): void {
    const session = this.findById(sessionId);
    if (session) this.changes.fire({ kind: "upserted", session });
  }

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
      unreadAt: null,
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

    this.emitUpserted(session.id);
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
    this.emitUpserted(sessionId);
  }

  patch(
    sessionId: string,
    patch: {
      title?: string;
      archived?: boolean;
      model?: ModelSelection | null;
      permissionMode?: SessionPermissionMode;
      /** true = 标记未读；false = 清除。不传保持原值。 */
      unread?: boolean;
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
    // 重复「标记未读」不刷新时间戳（ZCode `baseTaskMeta?.unreadAt ?? Date.now()`）：
    // 否则每点一次都会把未读视图里的排序打乱。
    const unreadAt =
      patch.unread === true
        ? (current.unreadAt ?? nowMs())
        : patch.unread === false
          ? null
          : current.unreadAt;
    // 模型与权限模式是会话设置，不是"用户又做了一件事"：沿用旧时间戳，
    // 否则切一次模型就会把侧栏任务顶到最上面（updatedAt 同时是列表排序键）。
    const updatedAt =
      patch.title !== undefined || patch.archived !== undefined
        ? nowMs()
        : current.updatedAt;

    this.sqlite
      .prepare(
        "UPDATE sessions SET title = ?, title_locked = ?, title_source = ?, archived = ?, provider_id = ?, model_id = ?, permission_mode = ?, unread_at = ?, updated_at = ? WHERE id = ?",
      )
      .run(
        title,
        titleSource === "custom" ? 1 : 0,
        titleSource,
        archived ? 1 : 0,
        model?.providerId ?? null,
        model?.modelId ?? null,
        permissionMode,
        unreadAt,
        updatedAt,
        sessionId,
      );

    this.emitUpserted(sessionId);
    return {
      ...current,
      title,
      titleSource,
      archived,
      model,
      permissionMode,
      unreadAt,
      updatedAt,
    };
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
    } else {
      this.sqlite
        .prepare(
          "UPDATE sessions SET status = ?, last_error = ?, updated_at = ? WHERE id = ?",
        )
        .run(
          phase,
          lastError === null ? null : JSON.stringify(lastError),
          nowMs(),
          sessionId,
        );
    }
    this.emitUpserted(sessionId);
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
    // 先取 projectId 再删：删除之后无法再回答"它属于哪个项目"，
    // 而客户端需要它决定侧栏里哪一组要更新。
    const projectId = this.findById(sessionId)?.projectId;
    this.fileCheckpoints.removeSession(sessionId);
    this.sqlite.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);
    if (projectId) this.changes.fire({ kind: "removed", sessionId, projectId });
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
    return (row?.max_row ?? 0) + 1;
  }

  appendRow(sessionId: string, row: WireConversationRow): number {
    // allocate + insert + bump 必须原子（ZCode 写路径统一在 transaction 内）：
    // 分离执行时两个并发 append 可能拿到同一 rowId，或 bump 与读取之间被
    // 其它写插入，产生 seq 空洞 → 客户端永远 resync。
    return transaction(this.sqlite, () => {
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
      this.bumpSeq(sessionId);
      return this.currentSeq(sessionId);
    });
  }

  /**
   * 更新已有行。
   *
   * 行的结构变化（例如工具调用从 running 变 success）走整行替换，
   * 而不是字段级 patch：调用方不必知道 payload 里有哪些字段，
   * 也就不可能出现"只更新了一半"的中间态。
   */
  replaceRow(sessionId: string, row: WireConversationRow): number {
    return transaction(this.sqlite, () => {
      this.sqlite
        .prepare(
          "UPDATE rows SET payload = ?, created_at = ? WHERE session_id = ? AND row_id = ?",
        )
        .run(JSON.stringify(row), row.createdAt, sessionId, row.rowId);
      this.bumpSeq(sessionId);
      return this.currentSeq(sessionId);
    });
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

  /**
   * 只读尾部窗口（快照专用）。
   *
   * 快照只带尾部 60 行，但 `readRows` 会把整段历史 JSON.parse 一遍——
   * 长会话每次订阅/resync 都重复这个成本。倒序 LIMIT 后反转，
   * SQLite 只需扫描窗口内的行。
   */
  readTailRows(sessionId: string, limit: number): WireConversationRow[] {
    const rows = readRows<{ payload: string }>(
      this.sqlite,
      "SELECT payload FROM rows WHERE session_id = ? ORDER BY row_id DESC LIMIT ?",
      sessionId,
      Math.max(1, Math.trunc(limit)),
    );
    return rows
      .map((row) => JSON.parse(row.payload) as WireConversationRow)
      .reverse();
  }

  /** 行总数（快照 totalCount 用；COUNT 不解析 payload，成本与行数无关）。 */
  countRows(sessionId: string): number {
    const row = readRow<{ total: number }>(
      this.sqlite,
      "SELECT COUNT(*) AS total FROM rows WHERE session_id = ?",
      sessionId,
    );
    return row?.total ?? 0;
  }

  /**
   * 游标制历史分页（ZCode `rows/range`）。
   *
   * 快照只带尾部窗口，更早的行由这里按 `rowId < beforeRowId` 反向取页，
   * 返回时反转成升序。逐行降级：读不懂的行退化成 `unreadable` 占位，
   * 不能让一条坏行使整个会话永远卷不到顶。
   *
   * 多取一条用于判断 `hasMore`，不额外发 COUNT 查询。
   */
  readRowsRange(
    sessionId: string,
    query: { beforeRowId?: number; limit: number },
  ): { rows: ConversationRow[]; hasMore: boolean } {
    const clauses = ["session_id = ?"];
    const params: unknown[] = [sessionId];
    if (query.beforeRowId !== undefined) {
      clauses.push("row_id < ?");
      params.push(query.beforeRowId);
    }
    params.push(query.limit + 1);

    const rows = readRows<{ payload: string }>(
      this.sqlite,
      `SELECT payload FROM rows WHERE ${clauses.join(" AND ")} ORDER BY row_id DESC LIMIT ?`,
      ...params,
    );
    const hasMore = rows.length > query.limit;
    const page = (hasMore ? rows.slice(0, query.limit) : rows).reverse();

    const parsed: ConversationRow[] = [];
    for (const row of page) {
      let value: unknown;
      try {
        value = JSON.parse(row.payload);
      } catch {
        // 连 JSON 都坏的行走不到 unreadable 合成（缺 rowId/turnId/createdAt），只能丢弃。
        continue;
      }
      const result = displayConversationRowSchema.safeParse(value);
      if (result.success) parsed.push(result.data);
    }
    return { rows: parsed, hasMore };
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
    this.sqlite
      .prepare("UPDATE sessions SET seq = seq + 1 WHERE id = ?")
      .run(sessionId);
  }

  /**
   * 启动时收口上次进程留下的"运行中"状态。
   *
   * Host 崩溃/被强杀时来不及写终态，数据库里会永久停在 running/prewarming。
   * 不重置的话，界面会把一个其实没在跑的会话显示成"正在执行"，
   * 而且再发消息会一直撞 session.busy。
   *
   * 对齐 ZCode v4 冷启动：不仅会话状态，**行也要收口**。旧实现只改
   * sessions.status，turnHeader 仍是 running、工具行仍是 inputStreaming；
   * 冷快照缺少活动 turn 时 UI 会把它们当成正在思考/正在执行，永远转圈。
   * 终态照 ZCode 用 `completedInterrupted`，工具行按"用户中断"收为
   * cancelled 并清掉 error（没有真实失败的证据，不伪造 red error）。
   */
  resetInterruptedStatuses(): number {
    const staleRows = readRows<{
      session_id: string;
      row_id: number;
      payload: string;
    }>(
      this.sqlite,
      `SELECT session_id, row_id, payload FROM rows
       WHERE (kind = 'turnHeader' AND json_extract(payload, '$.state') = 'running')
          OR (kind = 'toolCall' AND json_extract(payload, '$.status') IN ('inputStreaming','pendingApproval','running'))`,
    );
    const interruptedSessions = readRows<{ id: string }>(
      this.sqlite,
      "SELECT id FROM sessions WHERE status IN ('running','prewarming')",
    );

    const sessionIds = new Set<string>([
      ...interruptedSessions.map((row) => row.id),
      ...staleRows.map((row) => row.session_id),
    ]);
    if (sessionIds.size === 0) return 0;

    const repairedAt = nowMs();
    const updateRow = this.sqlite.prepare(
      "UPDATE rows SET payload = ? WHERE session_id = ? AND row_id = ?",
    );
    const updateSession = this.sqlite.prepare(
      "UPDATE sessions SET status = 'completedInterrupted', updated_at = ? WHERE id = ?",
    );

    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      for (const row of staleRows) {
        let parsed: WireConversationRow;
        try {
          parsed = JSON.parse(row.payload) as WireConversationRow;
        } catch {
          // 读不懂的行保持原样交给 UI 的 unreadable 占位；不能因为一条坏行
          // 让整个 Host 启动失败。
          continue;
        }
        let next: WireConversationRow | null = null;
        if (parsed.kind === "turnHeader" && parsed.state === "running") {
          next = {
            ...parsed,
            state: "completedInterrupted",
            endedAt: parsed.endedAt ?? repairedAt,
          };
        } else if (
          parsed.kind === "toolCall" &&
          isOpenToolStatus(parsed.status)
        ) {
          next = {
            ...parsed,
            status: "cancelled",
            endedAt: parsed.endedAt ?? repairedAt,
            error: undefined,
          };
        }
        if (next !== null) {
          updateRow.run(JSON.stringify(next), row.session_id, row.row_id);
        }
      }
      for (const sessionId of sessionIds) {
        updateSession.run(repairedAt, sessionId);
      }
      this.sqlite.exec("COMMIT");
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }

    // 启动修复同样是"会话变了"：订阅者（若已连接）应看到 completedInterrupted。
    for (const sessionId of sessionIds) this.emitUpserted(sessionId);
    return sessionIds.size;
  }
}

function isOpenToolStatus(status: string): boolean {
  return (
    status === "inputStreaming" ||
    status === "pendingApproval" ||
    status === "running"
  );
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
  unread_at: number | null;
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
    unreadAt: row.unread_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
