import type { DatabaseSync } from "node:sqlite";

/**
 * node:sqlite 的类型化读取辅助。
 *
 * node:sqlite 的 `all()` 返回 `Record<string, SQLOutputValue>[]`，无法直接断言
 * 成行类型（TS 会因两者不重叠而报错）。集中在这里做一次 unknown 转换，
 * 好处是"类型断言"只出现在一个可被审阅的地方，而不是散落在每个仓储里。
 *
 * 注意：这不会做任何运行时校验。行形状的正确性由两处保证：
 * 1. schema 由迁移文件定义，列名是字面量；
 * 2. 台账层统一用 toXxx() 做字段映射，字段缺失会立刻表现为 undefined 而非静默错误。
 */
export function readRows<T>(sqlite: DatabaseSync, sql: string, ...params: unknown[]): T[] {
  return sqlite.prepare(sql).all(...(params as never[])) as unknown as T[];
}

export function readRow<T>(
  sqlite: DatabaseSync,
  sql: string,
  ...params: unknown[]
): T | undefined {
  return sqlite.prepare(sql).get(...(params as never[])) as unknown as T | undefined;
}

export function execRun(sqlite: DatabaseSync, sql: string, ...params: unknown[]): void {
  sqlite.prepare(sql).run(...(params as never[]));
}
