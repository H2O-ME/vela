import type { DatabaseSync } from "node:sqlite";
import type { TurnFileCheckpoint } from "@vela/shared";
import { readRows } from "./sqlite-util.js";

/**
 * 轮级文件 checkpoint 仓储（从 SessionRepository 拆出，行数上限）。
 *
 * 与会话行分开的原因：checkpoint 只在展开文件变更卡 / 撤销时读写，
 * 不参与会话快照与 delta；放进 SessionRepository 会让那类高频路径
 * 背上一组与它无关的 SQL。
 */
export class TurnFileCheckpointRepository {
  constructor(private readonly sqlite: DatabaseSync) {}

  /** 同轮同路径重复落库按主键覆盖（幂等）；调用方负责先汇总首次 before。 */
  save(
    sessionId: string,
    turnId: string,
    entries: readonly TurnFileCheckpoint[],
  ): void {
    if (entries.length === 0) return;
    const insert = this.sqlite.prepare(
      `INSERT OR REPLACE INTO turn_file_checkpoints
        (session_id, turn_id, relative_path, before_content, after_content, additions, deletions, sequence, reverted_at)
       VALUES (?,?,?,?,?,?,?,?,NULL)`,
    );
    for (const entry of entries) {
      insert.run(
        sessionId,
        turnId,
        entry.relativePath,
        entry.beforeContent,
        entry.afterContent,
        entry.additions,
        entry.deletions,
        entry.sequence,
      );
    }
  }

  read(
    sessionId: string,
    turnId: string,
  ): (TurnFileCheckpoint & { revertedAt: number | null })[] {
    const rows = readRows<{
      relative_path: string;
      before_content: string | null;
      after_content: string | null;
      additions: number;
      deletions: number;
      sequence: number;
      reverted_at: number | null;
    }>(
      this.sqlite,
      `SELECT relative_path, before_content, after_content, additions, deletions, sequence, reverted_at
         FROM turn_file_checkpoints
        WHERE session_id = ? AND turn_id = ?
        ORDER BY sequence ASC`,
      sessionId,
      turnId,
    );
    return rows.map((row) => ({
      relativePath: row.relative_path,
      beforeContent: row.before_content,
      afterContent: row.after_content,
      additions: row.additions,
      deletions: row.deletions,
      sequence: row.sequence,
      revertedAt: row.reverted_at,
    }));
  }

  markReverted(sessionId: string, turnId: string, revertedAt: number): void {
    this.sqlite
      .prepare(
        "UPDATE turn_file_checkpoints SET reverted_at = ? WHERE session_id = ? AND turn_id = ?",
      )
      .run(revertedAt, sessionId, turnId);
  }

  /** 会话删除时清理；表没有外键，孤儿行会让文件正文永久留在库里。 */
  removeSession(sessionId: string): void {
    this.sqlite
      .prepare("DELETE FROM turn_file_checkpoints WHERE session_id = ?")
      .run(sessionId);
  }
}
