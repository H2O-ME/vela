import type { DatabaseSync } from "node:sqlite";

/**
 * 迁移契约，对齐 ZCode `packages/shared/src/sqlite-migrations/contract.ts`：
 *
 * - `id` 一旦发布不可复用；`previousIds` 用于迁移改号后沿用旧记账。
 * - `fingerprint` 是 checksum 输入。已发布的迁移禁止修改它，否则启动时直接报错，
 *   避免"本地改过 DDL 但记账仍显示已应用"这种最难排查的 schema 漂移。
 * - `apply` 是执行体。ZCode 允许 `apply` 与 `sql` 二选一（用于需要数据回填的迁移）；
 *   Vela 只保留 `apply`：所有语句都是应用内字面量常量，执行统一走 prepared statement，
 *   不把任何运行时文本交给 SQL 引擎。
 *
 * 铁律：已发布的迁移条目永不再改，只允许在末尾追加新条目。
 */
export interface SqliteMigration {
  readonly id: string;
  readonly previousIds?: readonly string[];
  readonly appVersion: string;
  readonly fingerprint: string;
  readonly apply: (db: DatabaseSync) => void;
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
    fingerprint: "projects/sessions/rows/providers/settings@v1",
    apply: (db) => {
      db.exec(`CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        root_path TEXT NOT NULL,
        pinned INTEGER NOT NULL DEFAULT 0,
        position INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last_opened_at INTEGER,
        deleted_at INTEGER
      )`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_projects_position ON projects(position)`);

      db.exec(`CREATE TABLE IF NOT EXISTS sessions (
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
      )`);
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions(project_id, updated_at)`,
      );
      db.exec(`CREATE INDEX IF NOT EXISTS idx_sessions_updated ON sessions(updated_at)`);

      db.exec(`CREATE TABLE IF NOT EXISTS rows (
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        row_id INTEGER NOT NULL,
        turn_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        payload TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (session_id, row_id)
      )`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_rows_session_row ON rows(session_id, row_id)`);

      db.exec(`CREATE TABLE IF NOT EXISTS providers (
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
      )`);

      db.exec(`CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )`);
    },
  },
];
