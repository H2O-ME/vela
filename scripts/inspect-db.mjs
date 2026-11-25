/**
 * 校验已落盘的数据库结构。
 *
 * 用途：Electron 启动后确认迁移确实执行、种子数据存在。
 * 只读，不写入任何内容。
 */
import { DatabaseSync } from "node:sqlite";

const file = process.argv[2];
if (!file) {
  console.error("usage: node scripts/inspect-db.mjs <path-to-vela.db>");
  process.exit(1);
}

const db = new DatabaseSync(file, { readOnly: true });

const tables = db
  .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
  .all()
  .map((row) => row.name);

const migrations = db.prepare("SELECT id, app_version FROM schema_migration").all();
const providers = db.prepare("SELECT id, name, kind, enabled FROM providers ORDER BY position").all();
const projectCount = db.prepare("SELECT COUNT(*) AS n FROM projects").get();

console.log(JSON.stringify({ tables, migrations, providers, projectCount }, null, 2));
db.close();
