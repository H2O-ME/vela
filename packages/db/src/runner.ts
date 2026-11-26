import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  MigrationChecksumError,
  migrations,
  type SqliteMigration,
} from "./migrations.js";

/**
 * 迁移执行器，对齐 ZCode `packages/shared/src/sqlite-migrations/runner.ts`：
 *
 * 1. 记账表存 id + checksum + app_version + applied_at。
 * 2. 已应用的迁移必须 checksum 一致，否则抛 MigrationChecksumError（schema 漂移防线）。
 * 3. 全部待应用迁移在**同一个** `begin immediate` 事务里执行，任一失败整体回滚。
 * 4. 同进程内按数据库路径串行 admission —— 两个 DatabaseSync 同时抢写会把
 *    第二个的同步锁等待变成死等，ZCode 为此显式做了 flights 去重。
 *
 * 与 ZCode 的差异：不实现表级备份。ZCode 面向的是积累多年用户数据的 CLI 数据库，
 * 备份是刚需；Vela 是全新项目、会话数据可由行重放恢复，暂不引入备份卷管理。
 * 一旦出现不可重放的用户数据（例如手动编辑过的配置），必须补上这一层。
 *
 * 关于本文件里的 SQL：全部是字面量常量，不接受任何运行时输入；
 * 所有业务值一律通过 prepared statement 占位符绑定。
 */
const flights = new Map<string, Promise<void>>();

export interface MigrationResult {
  applied: string[];
}

export async function migrate(
  db: DatabaseSync,
  list: readonly SqliteMigration[] = migrations,
): Promise<MigrationResult> {
  const location = databaseLocation(db);
  if (!location) return migrateExclusive(db, list);

  const previous = flights.get(location);
  let result: MigrationResult = { applied: [] };
  const flight = (async () => {
    if (previous) await previous.catch(() => undefined);
    result = migrateExclusive(db, list);
  })();
  flights.set(location, flight);
  try {
    await flight;
  } finally {
    if (flights.get(location) === flight) flights.delete(location);
  }
  return result;
}

function databaseLocation(db: DatabaseSync): string | undefined {
  const rows = db.prepare("pragma database_list").all();
  const main = rows.find((entry) => entry.name === "main");
  const file = main?.file;
  return typeof file === "string" && file ? file : undefined;
}

function migrateExclusive(db: DatabaseSync, list: readonly SqliteMigration[]): MigrationResult {
  db.exec(
    "create table if not exists schema_migration (id text primary key, checksum text not null, app_version text, applied_at integer not null)",
  );

  const appliedRows = db
    .prepare("select id, checksum from schema_migration")
    .all() as Array<{ id: string; checksum: string }>;
  const appliedById = new Map(appliedRows.map((row) => [row.id, row.checksum]));

  const pending: SqliteMigration[] = [];
  const rekeys: Array<{ id: string; fromId: string }> = [];
  const checksumUpgrades: Array<{ id: string; checksum: string }> = [];

  for (const migration of list) {
    const currentChecksum = fingerprintOf(migration);
    const accepted = [currentChecksum, ...(migration.previousChecksums ?? [])];
    const ids = [migration.id, ...(migration.previousIds ?? [])];
    const matched = ids.filter((id) => {
      const checksum = appliedById.get(id);
      if (checksum !== undefined && !accepted.includes(checksum)) {
        throw new MigrationChecksumError(id);
      }
      if (checksum !== undefined && checksum !== currentChecksum) {
        // 迁移内容未变，只是 checksum 算法升级：把记账更新为当前值。
        checksumUpgrades.push({ id, checksum: currentChecksum });
      }
      return checksum !== undefined;
    });

    if (matched.length === 0) {
      pending.push(migration);
    } else if (!matched.includes(migration.id)) {
      // 迁移改号：沿用旧记账，绝不重新执行 SQL（否则会重复建表/重复回填）。
      rekeys.push({ id: migration.id, fromId: matched[0]! });
    }
  }

  if (pending.length === 0 && rekeys.length === 0 && checksumUpgrades.length === 0) {
    return { applied: [] };
  }

  const insert = db.prepare(
    "insert into schema_migration (id, checksum, app_version, applied_at) values (?,?,?,?)",
  );
  const rekey = db.prepare(
    "insert into schema_migration (id, checksum, app_version, applied_at) select ?, checksum, app_version, applied_at from schema_migration where id=?",
  );
  const upgradeChecksum = db.prepare("update schema_migration set checksum = ? where id = ?");

  db.exec("begin immediate");
  try {
    for (const { id, fromId } of rekeys) rekey.run(id, fromId);
    for (const upgrade of checksumUpgrades) upgradeChecksum.run(upgrade.checksum, upgrade.id);

    for (const migration of pending) {
      // 逐条 prepared 执行：迁移语句是静态字面量，不接受运行时输入。
      for (const statement of migration.statements) {
        db.prepare(statement).run();
      }
      insert.run(migration.id, fingerprintOf(migration), migration.appVersion, Date.now());
    }

    db.exec("commit");
  } catch (error) {
    if (db.isTransaction) db.exec("rollback");
    throw error;
  }

  return { applied: pending.map((migration) => migration.id) };
}

/**
 * checksum 基于迁移 SQL 本身，而不是手写标签或函数源码。
 *
 * - 手写标签无法防止"改了 DDL 但忘了改标签"——这正是 schema 漂移的形态。
 * - 函数 toString() 在不同压缩/转译产物下会变化，用它会让"重新构建"被误判成
 *   "迁移被篡改"（AGENTS.md 明令禁止）。
 *
 * 因此迁移只能是纯 SQL；需要数据回填时追加新迁移写 SQL。
 */
function fingerprintOf(migration: SqliteMigration): string {
  return createHash("sha256").update(migration.statements.join("\n").trim()).digest("hex");
}
