import type { DatabaseSync } from "node:sqlite";
import type { VelaDb } from "@vela/db";
import {
  createId,
  isAuxiliarySessionKind,
  isSessionEnded,
  isWireConversationRow,
  nowMs,
  subagentRowSchema,
  type ConversationRow,
  type ModelSelection,
  type Session,
  type SessionChange,
  type SessionCreateInput,
  type SessionKind,
  type SessionErrorInfo,
  type SessionMetaState,
  type SessionPermissionMode,
  type SessionPhase,
  type SubagentRow,
  type WireConversationRow,
} from "@vela/shared";
import { Emitter, type Event } from "@vela/rpc";
import { readRow, readRows, transaction } from "./sqlite-util.js";
import { decodeStoredRow, displayRowColumns, type StoredDisplayRow } from "./stored-conversation-row.js";
export type { SessionRowRecord } from "./stored-conversation-row.js";
import { resetInterruptedStatuses } from "./session-startup-repair.js";
import { TurnFileCheckpointRepository } from "./turn-file-checkpoint-repository.js";
import { SessionQueueRepository } from "./session-queue-repository.js";
import { SessionGoalRepository } from "./session-goal-repository.js";

/**
 * 会话仓储。`seq` 是增量协议序号（行与状态补丁共用，客户端据此判连续性），
 * 存在 sessions 表上以便删会话时同生共死。持久状态字段是 `phase`
 * （ZCode `sessionPhaseSchema`），等待授权属于 `pendingInteractions` 不是阶段；
 * 列名仍是 `status`（迁移只追加），值域由 0002 迁移对齐。
 */

export class SessionRepository {
  /** 会话列表变更事件；挂仓储而非服务：SessionRuntime 直接写库（标题/phase），挂服务会漏推送。 */
  private readonly changes = new Emitter<SessionChange>();
  readonly fileCheckpoints: TurnFileCheckpointRepository;
  readonly queuedInputs: SessionQueueRepository;
  readonly goals: SessionGoalRepository;

  constructor(
    private readonly db: VelaDb,
    private readonly sqlite: DatabaseSync,
  ) {
    this.fileCheckpoints = new TurnFileCheckpointRepository(sqlite);
    this.queuedInputs = new SessionQueueRepository(sqlite);
    this.goals = new SessionGoalRepository(sqlite);
  }

  readonly onDidChange: Event<SessionChange> = (listener) =>
    this.changes.event(listener);

  /** 列表变更广播。auxiliary 子会话不发 upsert：侧栏由该事件驱动，发出会多出可见行。 */
  private emitUpserted(sessionId: string): void {
    const session = this.findById(sessionId);
    if (!session) return;
    if (isAuxiliarySessionKind(session.sessionKind)) return;
    this.changes.fire({ kind: "upserted", session });
  }

  list(query: { projectId?: string; includeArchived?: boolean }): Session[] {
    const clauses: string[] = [
      "deleted_at IS NULL",
      // 兜底过滤（主防线是 emitUpserted 不发事件）：旧行 session_kind 为 NULL，
      // COALESCE 后按 interactive 处理，照 ZCode 把 auxiliary 排除出任务列表。
      "COALESCE(session_kind, 'interactive') NOT IN ('subagent_child', 'workflow_child')",
    ];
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
      "SELECT * FROM sessions WHERE id = ? AND deleted_at IS NULL",
      sessionId,
    );
    return row ? toSession(row) : null;
  }

  /**
   * 创建会话。`sessionKind`/`parentSessionId` 只允许 Host 内部（子代理 runner）
   * 传入：`ISessionService.create` 走封闭的 strict schema，RPC 面伪造不出 auxiliary
   * 会话（照 ZCode：child session 由 lifecycle 铸造，不经用户入口）。
   */
  create(
    input: SessionCreateInput & {
      sessionKind?: SessionKind;
      parentSessionId?: string;
      permissionMode?: SessionPermissionMode;
    },
  ): Session {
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
      // 子会话继承父的权限模式（ZCode child 默认继承而非强制 yolo）；
      // 普通会话保持 build。
      permissionMode: input.permissionMode ?? "build",
      archived: false,
      unreadAt: null,
      sessionKind: input.sessionKind ?? "interactive",
      parentSessionId: input.parentSessionId ?? null,
      createdAt: now,
      updatedAt: now,
    };

    this.sqlite
      .prepare(
        "INSERT INTO sessions (id, project_id, title, title_locked, title_source, status, provider_id, model_id, reasoning_level, archived, seq, created_at, updated_at, session_kind, parent_session_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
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
        session.model?.options?.reasoningLevel ?? null,
        session.archived ? 1 : 0,
        0,
        session.createdAt,
        session.updatedAt,
        session.sessionKind,
        session.parentSessionId,
      );

    this.emitUpserted(session.id);
    return session;
  }

  /**
   * 自动标题（首条输入派生）。照 ZCode `titleSource`：只覆盖 `default`（生成后
   * 置 `generated`），`custom` 永不覆盖。曾复用 patch() 把系统标题标成用户锁定
   * 而无法再更新——布尔 titleLocked 区分不了"谁写的标题"。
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
        "UPDATE sessions SET title = ?, title_locked = ?, title_source = ?, archived = ?, provider_id = ?, model_id = ?, reasoning_level = ?, permission_mode = ?, unread_at = ?, updated_at = ? WHERE id = ?",
      )
      .run(
        title,
        titleSource === "custom" ? 1 : 0,
        titleSource,
        archived ? 1 : 0,
        model?.providerId ?? null,
        model?.modelId ?? null,
        model?.options?.reasoningLevel ?? null,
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
   * `undefined`=不动错误、null=清空、对象=失败详情；分开表达避免"改状态顺手清了
   * 错误"或"状态清了错误还挂着"两种相反事故（运行开始/正常结束都要清空）。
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

  /**
   * 软删除（ZCode `deleteTask` 的"列表不可见"）：行与历史保留在库里。
   * 真正的 DELETE 只走 `purge`（归档管理预检 + revision 校验之后）。
   * 重复删除幂等：已标记的会话不再重复发事件。
   */
  remove(sessionId: string): void {
    // 先取归属再标记：标记之后 findById 就查不到它了，
    // 而客户端需要 projectId 决定侧栏里哪一组要更新。
    const row = readRow<{ project_id: string; deleted_at: number | null }>(
      this.sqlite,
      "SELECT project_id, deleted_at FROM sessions WHERE id = ?",
      sessionId,
    );
    if (!row || row.deleted_at !== null) return;
    const now = nowMs();
    this.sqlite
      .prepare(
        "UPDATE sessions SET deleted_at = ?, updated_at = ? WHERE id = ?",
      )
      .run(now, now, sessionId);
    this.changes.fire({
      kind: "removed",
      sessionId,
      projectId: row.project_id,
    });
  }

  /**
   * 永久删除（ZCode `permanentlyDeleteArchivedTask` 的仓储面），仅已归档会话可删。
   * `expectedSeq` 是预检版本（与 seq 同源）：校验放在删除事务内而非调用方，
   * 预检后插入的新行让删除失败（`session.changed`），无"校验过又写进去"窗口。
   */
  purge(sessionId: string, expectedSeq: number): void {
    let projectId: string | null = null;
    transaction(this.sqlite, () => {
      const row = readRow<{
        archived: number;
        seq: number;
        project_id: string;
      }>(
        this.sqlite,
        "SELECT archived, seq, project_id FROM sessions WHERE id = ?",
        sessionId,
      );
      if (!row) throw new Error("session.not-found");
      if (row.archived !== 1) throw new Error("session.not-archived");
      if (row.seq !== expectedSeq) throw new Error("session.changed");
      projectId = row.project_id;
      this.fileCheckpoints.removeSession(sessionId);
      this.goals.removeSession(sessionId);
      // rows 表带 ON DELETE CASCADE；checkpoints 没有 FK，必须显式清。
      this.sqlite.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);
    });
    if (projectId) this.changes.fire({ kind: "removed", sessionId, projectId });
  }

  /**
   * 分配下一个行号并推进会话序号。用 MAX(row_id)+1 而非自增列：行号语义是
   * "会话内位置"，复合主键下自增列无法保证会话内连续，而连续性是 delta 协议
   * 判断"有没有漏行"的依据。
   */
  allocateRowId(sessionId: string): number {
    const row = readRow<{ max_row: number }>(
      this.sqlite,
      "SELECT COALESCE(MAX(row_id), 0) AS max_row FROM rows WHERE session_id = ?",
      sessionId,
    );
    return (row?.max_row ?? 0) + 1;
  }

  appendRow(sessionId: string, row: WireConversationRow, queueItemId?: string): number {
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
      if (queueItemId !== undefined) {
        if (row.kind !== "userInput") throw new Error("queue.handoff-requires-user-input");
        this.queuedInputs.consume(sessionId, queueItemId);
      }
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
  replaceRow(sessionId: string, row: WireConversationRow, updateRelated?: () => void): number {
    return transaction(this.sqlite, () => {
      updateRelated?.();
      this.sqlite
        .prepare(
          "UPDATE rows SET payload = ?, created_at = ? WHERE session_id = ? AND row_id = ?",
        )
        .run(JSON.stringify(row), row.createdAt, sessionId, row.rowId);
      this.bumpSeq(sessionId);
      return this.currentSeq(sessionId);
    });
  }

  /** Model history and tool projections consume only understood rows. */
  readRows(sessionId: string): WireConversationRow[] {
    return this.readDisplayRows(sessionId).filter(isWireConversationRow);
  }

  readTurnHeader(sessionId: string, turnId: string) {
    const stored = readRow<StoredDisplayRow>(this.sqlite,
      `SELECT ${displayRowColumns} FROM rows WHERE session_id = ? AND turn_id = ? AND kind = 'turnHeader' ORDER BY row_id LIMIT 1`,
      sessionId, turnId);
    const row = stored && decodeStoredRow(stored);
    return row?.kind === "turnHeader" ? row : null;
  }

  readDisplayRows(sessionId: string): ConversationRow[] {
    return readRows<StoredDisplayRow>(
      this.sqlite,
      `SELECT ${displayRowColumns} FROM rows WHERE session_id = ? ORDER BY row_id ASC`,
      sessionId,
    ).map(decodeStoredRow);
  }

  readRowById(sessionId: string, rowId: number): ConversationRow | null {
    const row = readRow<StoredDisplayRow>(this.sqlite,
      `SELECT ${displayRowColumns} FROM rows WHERE session_id = ? AND row_id = ?`, sessionId, rowId);
    return row ? decodeStoredRow(row) : null;
  }

  /** 只读尾部窗口（快照专用）：倒序 LIMIT 后反转，避免 JSON.parse 整段历史。
   * 快照只带 60 行，长会话每次订阅/resync 都重复全量解析没有意义。 */
  readTailRows(sessionId: string, limit: number): ConversationRow[] {
    const rows = readRows<StoredDisplayRow>(
      this.sqlite,
      `SELECT ${displayRowColumns} FROM rows WHERE session_id = ? ORDER BY row_id DESC LIMIT ?`,
      sessionId,
      Math.max(1, Math.trunc(limit)),
    );
    return rows.reverse().map(decodeStoredRow);
  }

  /** 跨会话读取全部子智能体行（Host 启动回填投影用）；按 (session_id, row_id) 排序。 */
  readSubagentRows(): Array<{ sessionId: string; row: SubagentRow }> {
    const rows = readRows<{ session_id: string; payload: string }>(
      this.sqlite,
      "SELECT session_id, payload FROM rows WHERE kind = 'subagent' AND json_valid(payload) ORDER BY session_id, row_id",
    );
    const result: Array<{ sessionId: string; row: SubagentRow }> = [];
    for (const row of rows) {
      // 旧行可能缺少当前投影所需字段。跳过它，避免一次历史回放阻断所有会话启动。
      const parsed = subagentRowSchema.safeParse(JSON.parse(row.payload));
      if (parsed.success) {
        result.push({ sessionId: row.session_id, row: parsed.data });
      }
    }
    return result;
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

  /** 全序首行 id。快照只带尾窗，firstRowId 必须是全会话首行，否则 hasOlderRows
   * 恒 false、长会话无法向上加载（ZCode 先取全序首行再 slice 尾窗）。 */
  firstRowId(sessionId: string): number | null {
    const row = readRow<{ row_id: number | null }>(
      this.sqlite,
      "SELECT MIN(row_id) AS row_id FROM rows WHERE session_id = ?",
      sessionId,
    );
    return row?.row_id ?? null;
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

    const rows = readRows<StoredDisplayRow>(
      this.sqlite,
      `SELECT ${displayRowColumns} FROM rows WHERE ${clauses.join(" AND ")} ORDER BY row_id DESC LIMIT ?`,
      ...params,
    );
    const hasMore = rows.length > query.limit;
    const page = (hasMore ? rows.slice(0, query.limit) : rows).reverse();

    return { rows: page.map(decodeStoredRow), hasMore };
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
   * 启动时收口"运行中"状态（实现见 session-startup-repair.ts，
   * 对齐 ZCode v4 冷启动：状态与行都收口为 completedInterrupted）。
   */
  resetInterruptedStatuses(): number {
    return resetInterruptedStatuses(this.sqlite, (sessionId) =>
      this.emitUpserted(sessionId),
    );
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
  reasoning_level: string | null;
  permission_mode: string;
  archived: number;
  unread_at: number | null;
  deleted_at: number | null;
  session_kind: string | null;
  parent_session_id: string | null;
  seq: number;
  created_at: number;
  updated_at: number;
}

/** 库里的 session_kind 只写封闭枚举；脏值按 interactive 处理（旧行 NULL 同语义）。 */
function toSessionKind(value: string | null): SessionKind {
  return value === "subagent_child" || value === "workflow_child"
    ? value
    : "interactive";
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
        ? {
            providerId: row.provider_id,
            modelId: row.model_id,
            // 档位随会话持久化（照 ZCode options.reasoningLevel）；旧会话缺值省略 options。
            ...(row.reasoning_level ? { options: { reasoningLevel: row.reasoning_level } } : {}),
          }
        : null,
    permissionMode: row.permission_mode as SessionPermissionMode,
    archived: row.archived === 1,
    unreadAt: row.unread_at,
    sessionKind: toSessionKind(row.session_kind),
    parentSessionId: row.parent_session_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
