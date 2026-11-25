import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * 持久化模型。
 *
 * 约定：
 * - 主键一律 TEXT（带前缀的 UUID），避免多端同步时自增 id 冲突。
 * - 时间一律 INTEGER 毫秒时间戳，避免时区与字符串比较问题。
 * - 布尔一律 INTEGER 0/1（SQLite 无原生布尔）。
 * - 结构化负载存 TEXT（JSON），因为 SQLite JSON1 扩展在跨版本时行为不稳，
 *   且这些负载只在应用内读取，不需要 SQL 层查询内部字段。
 */

export const projects = sqliteTable(
  "projects",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    rootPath: text("root_path").notNull(),
    pinned: integer("pinned").notNull().default(0),
    position: integer("position").notNull().default(0),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    lastOpenedAt: integer("last_opened_at"),
    deletedAt: integer("deleted_at"),
  },
  (table) => [index("idx_projects_position").on(table.position)],
);

export const sessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    titleLocked: integer("title_locked").notNull().default(0),
    status: text("status").notNull().default("idle"),
    providerId: text("provider_id"),
    modelId: text("model_id"),
    archived: integer("archived").notNull().default(0),
    seq: integer("seq").notNull().default(0),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    index("idx_sessions_project").on(table.projectId, table.updatedAt),
    index("idx_sessions_updated").on(table.updatedAt),
  ],
);

/**
 * 行存储。row_id 在单个 session 内单调递增，是 delta 协议里定位行的依据；
 * 因此用 (session_id, row_id) 复合主键，而不是全局自增。
 */
export const rows = sqliteTable(
  "rows",
  {
    sessionId: text("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    rowId: integer("row_id").notNull(),
    turnId: text("turn_id").notNull(),
    kind: text("kind").notNull(),
    payload: text("payload").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.rowId] }),
    index("idx_rows_session_row").on(table.sessionId, table.rowId),
  ],
);

export const providers = sqliteTable("providers", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  kind: text("kind").notNull(),
  baseUrl: text("base_url"),
  /** 密钥仅在主进程内可解密读取；此列存密文，绝不下发给 renderer。 */
  apiKeyCipher: text("api_key_cipher"),
  models: text("models").notNull().default("[]"),
  enabled: integer("enabled").notNull().default(1),
  isBuiltin: integer("is_builtin").notNull().default(0),
  position: integer("position").notNull().default(0),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: integer("updated_at").notNull(),
});
