import { DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import * as schema from "./schema.js";
import { migrate } from "./runner.js";

export type VelaDb = ReturnType<typeof createDrizzle>;

export interface OpenDatabaseResult {
  db: VelaDb;
  sqlite: DatabaseSync;
  close(): void;
}

/**
 * 用 node:sqlite 作为驱动，经 drizzle 的 sqlite-proxy 接入 ORM。
 *
 * 为什么不用 better-sqlite3：它是原生模块，需要 MSVC 编译；Electron 的 ABI
 * 又与应用 Node 版本不同，每次升级都要 rebuild。node:sqlite 是 Electron 内置的，
 * 零编译、零 ABI 风险，代价是必须走 proxy 适配层——这就是本文件存在的理由。
 *
 * 参数绑定：所有业务值都经 prepared statement 占位符传入，绝不字符串拼接。
 */
function createDrizzle(sqlite: DatabaseSync) {
  return drizzle(
    async (sqlText, params, method) => {
      const statement = sqlite.prepare(sqlText);
      if (method === "run") {
        statement.run(...(params as never[]));
        return { rows: [] };
      }
      // drizzle proxy 要求二维数组：外层行、内层列值；列顺序与 select 字段顺序一致，
      // 因此这里依赖 SQLite 返回对象的插入顺序（V8 对字符串键保持插入序）。
      const rows = statement
        .all(...(params as never[]))
        .map((row) => Object.values(row as Record<string, unknown>));
      return { rows };
    },
    { schema },
  );
}

/**
 * 打开数据库并完成迁移。
 *
 * 迁移是异步的（ZCode 的 admission 串行化是 Promise），所以启动路径必须是 async；
 * 在 Electron Host 里由 host 初始化 await 它，确保首个 RPC 请求到达时 schema 已就绪。
 */
export async function openDatabase(filePath: string): Promise<OpenDatabaseResult> {
  const sqlite = new DatabaseSync(filePath);
  try {
    applyPragmas(sqlite);
    await migrate(sqlite);
  } catch (error) {
    sqlite.close();
    throw error;
  }

  return {
    db: createDrizzle(sqlite),
    sqlite,
    close: () => sqlite.close(),
  };
}

/**
 * WAL + 外键 + 适度同步级别：
 * - WAL 让读写不互相阻塞（会话流式写入时 UI 仍能查询）。
 * - foreign_keys 在 SQLite 里默认关闭，必须显式打开，否则级联删除不生效。
 * - NORMAL 在 WAL 下是安全且更快的选择。
 */
function applyPragmas(sqlite: DatabaseSync): void {
  sqlite.exec("PRAGMA journal_mode = WAL");
  sqlite.exec("PRAGMA synchronous = NORMAL");
  sqlite.exec("PRAGMA foreign_keys = ON");
  sqlite.exec("PRAGMA busy_timeout = 5000");
}
