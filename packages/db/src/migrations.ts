/**
 * 迁移契约，对齐 ZCode `packages/shared/src/sqlite-migrations/contract.ts`：
 *
 * - `id` 一旦发布不可复用；`previousIds` 用于迁移改号后沿用旧记账。
 * - `statements` 是 checksum 输入，也是执行体。每条都是**静态字面量**；
 *   已发布的内容禁止修改，否则启动时直接报错，避免"本地改过 DDL
 *   但记账仍显示已应用"这种最难排查的 schema 漂移。
 * - 只允许纯 SQL 迁移。需要数据回填时追加**新**迁移写 SQL，而不是在 apply
 *   函数里写代码：代码的 checksum 只能靠 `toString()`，而它在不同
 *   bundler/压缩产物下会变（AGENTS.md 明令禁止），等于没有防线。
 *
 * 执行用逐条 `prepare(...).run()` 而不是 `exec(整段)`：
 * 既避免多语句解析带来的注入面，也让每条 DDL 的错误定位到具体语句。
 *
 * 铁律：已发布的迁移条目永不再改，只允许在末尾追加新条目。
 */
export interface SqliteMigration {
  readonly id: string;
  readonly previousIds?: readonly string[];
  /**
   * 历史 checksum。
   *
   * 只用于"迁移内容未变、只是 checksum 算法升级"这一类改动的平滑过渡：
   * 命中历史值时不报错，而是把记账里的 checksum 更新为当前值。
   * **不能**用它来掩盖迁移内容真的被改过 —— 那属于 schema 漂移。
   */
  readonly previousChecksums?: readonly string[];
  readonly appVersion: string;
  /** 迁移语句。必须是字面量，禁止任何运行时拼接。 */
  readonly statements: readonly string[];
}

export class MigrationChecksumError extends Error {
  constructor(readonly migrationId: string) {
    super(`Migration checksum mismatch: ${migrationId}`);
    this.name = "MigrationChecksumError";
  }
}

export const migrations: readonly SqliteMigration[] = [
  {
    id: "0001_initial",
    appVersion: "0.1.0",
    // 旧实现用语义标签当 checksum；算法改为哈希 DDL 后保留旧值以平滑升级。
    previousChecksums: [
      "0b52164705c6108873546ba820006e005fc0d6e4796f48f83b3e5cb7a021d6d9",
    ],
    statements: [
      `CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        root_path TEXT NOT NULL,
        pinned INTEGER NOT NULL DEFAULT 0,
        position INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last_opened_at INTEGER,
        deleted_at INTEGER
      )`,
      `CREATE INDEX IF NOT EXISTS idx_projects_position ON projects(position)`,

      `CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        title_locked INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'idle',
        provider_id TEXT,
        model_id TEXT,
        archived INTEGER NOT NULL DEFAULT 0,
        seq INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions(project_id, updated_at)`,
      `CREATE INDEX IF NOT EXISTS idx_sessions_updated ON sessions(updated_at)`,

      `CREATE TABLE IF NOT EXISTS rows (
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        row_id INTEGER NOT NULL,
        turn_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        payload TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (session_id, row_id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_rows_session_row ON rows(session_id, row_id)`,

      `CREATE TABLE IF NOT EXISTS providers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        base_url TEXT,
        api_key_cipher TEXT,
        models TEXT NOT NULL DEFAULT '[]',
        enabled INTEGER NOT NULL DEFAULT 1,
        is_builtin INTEGER NOT NULL DEFAULT 0,
        position INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,

      `CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
    ],
  },
  {
    id: "0002_session_phase_state",
    appVersion: "0.1.0",
    /**
     * 会话状态模型对齐 ZCode：扁平 status → phase + 独立的标题来源与错误载荷。
     *
     * 数据回填不做"尽力而为"：旧值里 running/waiting_approval/cancelled 都表示
     * "上一轮没有正常结束"，统一收口为 completedInterrupted；idle 则按有无行
     * 区分"从未开始"（draft）与"已完成"（completedSuccess）。
     */
    statements: [
      `ALTER TABLE sessions ADD COLUMN title_source TEXT NOT NULL DEFAULT 'default'`,
      `ALTER TABLE sessions ADD COLUMN last_error TEXT`,
      `UPDATE sessions SET title_source = 'custom' WHERE title_locked = 1`,
      `UPDATE sessions SET status = 'completedInterrupted' WHERE status IN ('running','waiting_approval','cancelled')`,
      `UPDATE sessions SET status = CASE
        WHEN EXISTS (SELECT 1 FROM rows WHERE rows.session_id = sessions.id) THEN 'completedSuccess'
        ELSE 'draft'
      END WHERE status = 'idle'`,
    ],
  },
  {
    id: "0003_session_permission_mode",
    appVersion: "0.1.0",
    /**
     * 会话权限模式（ZCode 权限轴三档 build / guarded / yolo）。
     * 旧会话没有选择过，回填 `build` = 逐次询问，保持升级前的行为。
     */
    statements: [
      `ALTER TABLE sessions ADD COLUMN permission_mode TEXT NOT NULL DEFAULT 'build'`,
    ],
  },
  {
    id: "0004_turn_file_checkpoints",
    appVersion: "0.1.0",
    /**
     * 轮级文件 checkpoint（ZCode `CheckpointCreated` 的持久化对应物）。
     *
     * 一行 = 一轮内某个文件从首次写入前到最后一次写入后的完整内容。
     * 轮尾聚合值另存在 turnHeader 行里；这张表只在展开明细 / 撤销预检时读，
     * 不进入会话快照，避免长会话帧体积随历史线性膨胀。
     *
     * `reverted_at` 为空表示仍可撤销；撤销后保留内容以便审计，但不再重复应用。
     */
    statements: [
      `CREATE TABLE IF NOT EXISTS turn_file_checkpoints (
        session_id TEXT NOT NULL,
        turn_id TEXT NOT NULL,
        relative_path TEXT NOT NULL,
        before_content TEXT,
        after_content TEXT,
        additions INTEGER NOT NULL,
        deletions INTEGER NOT NULL,
        sequence INTEGER NOT NULL,
        reverted_at INTEGER,
        PRIMARY KEY (session_id, turn_id, relative_path)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_turn_file_checkpoints_turn ON turn_file_checkpoints(session_id, turn_id)`,
    ],
  },
  {
    id: "0005_session_unread_at",
    appVersion: "0.1.0",
    /**
     * 未读标记（ZCode task meta `unreadAt`）。
     *
     * null = 已读；右键/顶栏「标记未读」写入时间，打开会话清除。用时间戳而不是
     * 布尔，未读视图按它排序。旧会话没有标记，默认已读。
     */
    statements: [`ALTER TABLE sessions ADD COLUMN unread_at INTEGER`],
  },
  {
    id: "0006_session_deleted_at",
    appVersion: "0.1.0",
    /**
     * 软删除标记（ZCode `deleteTask` 的"列表不可见"语义）。
     *
     * 侧栏删除先写 deleted_at，行与历史保留在库里；真正的 DELETE 只发生在
     * 归档管理的"预检 + revision 校验"之后（ZCode `permanentlyDeleteArchivedTask`）。
     * 旧数据没有标记（NULL），视为未删除。
     */
    statements: [`ALTER TABLE sessions ADD COLUMN deleted_at INTEGER`],
  },
  {
    id: "0007_session_subagent_kind",
    appVersion: "0.1.0",
    /**
     * 子代理会话（ZCode `zcodeSessionKindSchema` 的 `subagent_child`）。
     *
     * Agent 工具派生的 child 是真实 session（不是 ephemeral），带 session_kind 标记，
     * 被 `isAuxiliarySessionKind()` 排除出普通任务列表/索引，可只读查看但不占侧栏行。
     * 旧会话没有标记（NULL），读取时按 `interactive` 处理。
     * parent_session_id 记录直属父会话（归属/trace 用，不参与项目归属改写）。
     */
    statements: [
      `ALTER TABLE sessions ADD COLUMN session_kind TEXT`,
      `ALTER TABLE sessions ADD COLUMN parent_session_id TEXT`,
    ],
  },
  {
    id: "0008_session_reasoning_level",
    appVersion: "0.1.0",
    /**
     * 会话模型选择的推理档位（照 ZCode `ModelSelection.options.reasoningLevel`）。
     *
     * 修复原因：子智能体设置了推理档位后，`assertCanSend` 从会话仓储读回的
     * model 只有 providerId/modelId，档位在持久化往返中丢失，请求链路拿不到。
     * 新增独立列保存档位字符串；NULL = 未选择（ZCode 合法状态，不自动补默认档）。
     */
    statements: [`ALTER TABLE sessions ADD COLUMN reasoning_level TEXT`],
  },
  {
    id: "0009_session_input_queue",
    appVersion: "0.1.0",
    statements: [
      `CREATE TABLE session_input_queue (
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        queue_item_id TEXT NOT NULL,
        position INTEGER NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('queued', 'promoting', 'starting')),
        payload TEXT NOT NULL,
        PRIMARY KEY (session_id, queue_item_id)
      )`,
    ],
  },
  {
    id: "0010_file_write_intents",
    appVersion: "0.1.0",
    statements: [
      `ALTER TABLE turn_file_checkpoints ADD COLUMN uncertain INTEGER NOT NULL DEFAULT 0`,
      `CREATE TABLE turn_file_write_intents (
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        turn_id TEXT NOT NULL,
        relative_path TEXT NOT NULL,
        before_content TEXT,
        after_content TEXT NOT NULL,
        PRIMARY KEY (session_id, turn_id, relative_path)
      )`,
    ],
  },
  {
    id: "0011_file_rewind_progress",
    appVersion: "0.1.0",
    statements: [
      `ALTER TABLE turn_file_checkpoints ADD COLUMN rewind_stage TEXT
       CHECK (rewind_stage IN ('pending','applying','restored','needsReview'))`,
      `ALTER TABLE turn_file_checkpoints ADD COLUMN rewind_identity TEXT`,
      `CREATE INDEX idx_interrupted_rewinds ON turn_file_checkpoints(session_id, turn_id)
       WHERE rewind_stage IS NOT NULL AND reverted_at IS NULL`,
    ],
  },
  {
    id: "0012_session_goals",
    appVersion: "0.1.0",
    /**
     * 会话目标（`/goal`，照 ZCode `session_goals` 表的 Vela 子集）。
     *
     * 一行 = 一个会话的当前目标（PK = session_id）：set/replace 整行替换，
     * pause/resume 只改 status，clear 按 session_id 删除。`iterations` 与
     * `verifications` 是 JSON 数组（迭代计数低频写，整份读写足够）。
     * `active_run_started_at_ms` 非空表示有续跑轮在跑，Host 启动时按
     * `status='active'` 且该列非空收口为 paused（进程已死，跑动不存在）。
     */
    statements: [
      `CREATE TABLE session_goals (
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        target_id TEXT NOT NULL,
        objective TEXT NOT NULL,
        summary_title TEXT,
        summary_hidden INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL CHECK (status IN ('active','paused','verifying','verified','notSatisfied','failed')),
        iteration INTEGER NOT NULL DEFAULT 1,
        time_used_seconds INTEGER NOT NULL DEFAULT 0,
        tokens_used INTEGER NOT NULL DEFAULT 0,
        token_budget INTEGER,
        active_run_started_at_ms INTEGER,
        iterations TEXT NOT NULL DEFAULT '[]',
        verifications TEXT NOT NULL DEFAULT '[]',
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (session_id)
      )`,
    ],
  },
  {
    id: "0013_session_pinned",
    appVersion: "0.1.0",
    /**
     * 会话置顶（侧栏任务置顶分区，照 ZCode task meta 的 pinned 位）。
     *
     * 旧行默认 0（未置顶）；置顶分区只在侧栏「按项目」视图渲染，
     * timeline 视图不分段（ZCode 同语义）。
     */
    statements: [
      `ALTER TABLE sessions ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0`,
    ],
  },
];
