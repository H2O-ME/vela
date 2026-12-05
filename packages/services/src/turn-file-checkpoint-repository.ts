import type { DatabaseSync } from "node:sqlite";
import { readFile, stat } from "node:fs/promises";
import type { TurnFileChangeSummary } from "@vela/shared";
import { readRow, readRows, transaction } from "./sqlite-util.js";
import { nextCheckpoint, type FileWriteChange } from "./session-file-changes.js";
import { resolveCheckpointPath, type RewindStage, type StoredTurnFileCheckpoint } from "./session-file-rewind.js";

interface WriteIntent extends FileWriteChange {
  after: string;
  sessionId: string;
  turnId: string;
  rootPath: string;
}

export class TurnFileCheckpointRepository {
  constructor(private readonly sqlite: DatabaseSync) {}

  /** The intent commits before the first byte is written. Its cleanup and the
   * confirmed checkpoint commit together after the filesystem operation. */
  prepare(sessionId: string, turnId: string, change: FileWriteChange) {
    this.sqlite.prepare(
      `INSERT INTO turn_file_write_intents (session_id, turn_id, relative_path, before_content, after_content)
       VALUES (?,?,?,?,?)`,
    ).run(sessionId, turnId, change.relativePath, change.before, change.after);
    return (status: "unchanged" | "uncertain") => this.settle(sessionId, turnId, change, status);
  }

  settle(sessionId: string, turnId: string, change: FileWriteChange, status: "applied" | "unchanged" | "uncertain") {
    transaction(this.sqlite, () => {
      if (status !== "unchanged") {
        const previous = readRow<StoredTurnFileCheckpoint>(this.sqlite,
          `SELECT relative_path AS relativePath, before_content AS beforeContent, after_content AS afterContent,
                  sequence, uncertain FROM turn_file_checkpoints
           WHERE session_id = ? AND turn_id = ? AND relative_path = ? AND reverted_at IS NULL`,
          sessionId, turnId, change.relativePath);
        const sequence = previous?.sequence ?? readRow<{ seq: number }>(this.sqlite,
          "SELECT COALESCE(MAX(sequence), -1) + 1 AS seq FROM turn_file_checkpoints WHERE session_id = ? AND turn_id = ?",
          sessionId, turnId)!.seq;
        const entry = nextCheckpoint(change, status === "uncertain" || previous?.uncertain ? undefined : previous, sequence);
        if (entry) {
          this.sqlite.prepare(
            `INSERT OR REPLACE INTO turn_file_checkpoints
              (session_id,turn_id,relative_path,before_content,after_content,additions,deletions,sequence,reverted_at,uncertain)
             VALUES (?,?,?,?,?,?,?,?,NULL,?)`,
          ).run(sessionId, turnId, entry.relativePath, entry.beforeContent, entry.afterContent,
            entry.additions, entry.deletions, entry.sequence, Number(status === "uncertain"));
        } else {
          this.sqlite.prepare("DELETE FROM turn_file_checkpoints WHERE session_id = ? AND turn_id = ? AND relative_path = ?")
            .run(sessionId, turnId, change.relativePath);
        }
        const summary = this.summary(sessionId, turnId);
        this.sqlite.prepare(
          summary
            ? "UPDATE rows SET payload = json_set(payload,'$.fileChanges',json(?)) WHERE session_id = ? AND turn_id = ? AND kind = 'turnHeader'"
            : "UPDATE rows SET payload = json_remove(payload,'$.fileChanges') WHERE session_id = ? AND turn_id = ? AND kind = 'turnHeader'",
        ).run(...(summary ? [JSON.stringify(summary), sessionId, turnId] : [sessionId, turnId]));
      }
      this.sqlite.prepare("DELETE FROM turn_file_write_intents WHERE session_id = ? AND turn_id = ? AND relative_path = ?")
        .run(sessionId, turnId, change.relativePath);
    });
  }

  /** Inspect the existing bytes only. An ambiguous write stays visible but
   * cannot be rewound, even if the file happens to match the intended text later. */
  async recoverInterruptedWrites(): Promise<void> {
    const intents = readRows<WriteIntent>(this.sqlite,
      `SELECT i.session_id AS sessionId, i.turn_id AS turnId, i.relative_path AS relativePath,
              i.before_content AS before, i.after_content AS after, p.root_path AS rootPath
       FROM turn_file_write_intents i JOIN sessions s ON s.id = i.session_id JOIN projects p ON p.id = s.project_id`);
    for (const intent of intents) {
      const status = await inspectIntent(intent);
      this.settle(intent.sessionId, intent.turnId, intent, status);
    }
  }

  summary(sessionId: string, turnId: string): TurnFileChangeSummary | undefined {
    const row = readRow<{ files: number; additions: number; deletions: number }>(this.sqlite,
      `SELECT COUNT(*) AS files, SUM(additions) AS additions, SUM(deletions) AS deletions
       FROM turn_file_checkpoints WHERE session_id = ? AND turn_id = ? AND reverted_at IS NULL`, sessionId, turnId);
    return row?.files ? { ...row, state: "active" } : undefined;
  }

  read(sessionId: string, turnId: string): StoredTurnFileCheckpoint[] {
    return readRows<StoredTurnFileCheckpoint>(this.sqlite,
      `SELECT relative_path AS relativePath, before_content AS beforeContent, after_content AS afterContent,
              additions, deletions, sequence, reverted_at AS revertedAt, uncertain,
              rewind_stage AS rewindStage, rewind_identity AS rewindIdentity
       FROM turn_file_checkpoints WHERE session_id = ? AND turn_id = ? ORDER BY sequence`, sessionId, turnId);
  }

  interruptedRewinds(): Array<{ sessionId: string; turnId: string }> {
    return readRows(this.sqlite, `SELECT DISTINCT session_id AS sessionId, turn_id AS turnId FROM turn_file_checkpoints
      WHERE rewind_stage IS NOT NULL AND reverted_at IS NULL`);
  }

  beginRewind(sessionId: string, turnId: string, identities: ReadonlyMap<string, string>): void {
    const put = this.sqlite.prepare(`UPDATE turn_file_checkpoints SET rewind_stage='pending', rewind_identity=?
      WHERE session_id=? AND turn_id=? AND relative_path=? AND rewind_stage IS NULL AND reverted_at IS NULL`);
    transaction(this.sqlite, () => {
      for (const [path, id] of identities) {
        if (put.run(id, sessionId, turnId, path).changes !== 1) throw new Error("file-rewind.state-changed");
      }
    });
  }

  setRewindStage(sessionId: string, turnId: string, path: string, stage: RewindStage, identity?: string): void {
    const updated = this.sqlite.prepare(`UPDATE turn_file_checkpoints SET rewind_stage=?, rewind_identity=COALESCE(?, rewind_identity)
      WHERE session_id=? AND turn_id=? AND relative_path=? AND rewind_stage IS NOT NULL AND reverted_at IS NULL`)
      .run(stage, identity ?? null, sessionId, turnId, path);
    if (updated.changes !== 1) throw new Error("file-rewind.state-changed");
  }

  discardRewind(sessionId: string, turnId: string): void {
    this.sqlite.prepare(`UPDATE turn_file_checkpoints SET rewind_stage=NULL, rewind_identity=NULL
      WHERE session_id=? AND turn_id=? AND reverted_at IS NULL`).run(sessionId, turnId);
  }

  markReverted(sessionId: string, turnId: string, revertedAt: number): void {
    this.sqlite.prepare("UPDATE turn_file_checkpoints SET reverted_at = ? WHERE session_id = ? AND turn_id = ? AND reverted_at IS NULL")
      .run(revertedAt, sessionId, turnId);
  }

  markUncertain(sessionId: string, turnId: string, paths: readonly string[]): void {
    if (paths.length === 0) return;
    const update = this.sqlite.prepare(
      "UPDATE turn_file_checkpoints SET uncertain = 1 WHERE session_id = ? AND turn_id = ? AND relative_path = ? AND reverted_at IS NULL",
    );
    transaction(this.sqlite, () => {
      for (const path of paths) update.run(sessionId, turnId, path);
    });
  }

  removeSession(sessionId: string): void {
    this.sqlite.prepare("DELETE FROM turn_file_checkpoints WHERE session_id = ?").run(sessionId);
    this.sqlite.prepare("DELETE FROM turn_file_write_intents WHERE session_id = ?").run(sessionId);
  }
}

async function inspectIntent(intent: WriteIntent): Promise<"applied" | "unchanged" | "uncertain"> {
  try {
    const path = await resolveCheckpointPath(intent.rootPath, intent.relativePath);
    if (!path) return "uncertain";
    const info = await stat(path);
    const after = Buffer.from(intent.after, "utf8");
    const before = intent.before === null ? null : Buffer.from(intent.before, "utf8");
    if (!info.isFile() || (info.size !== after.length && info.size !== before?.length)) return "uncertain";
    const current = await readFile(path);
    if (current.equals(after)) return "applied";
    return before && current.equals(before) ? "unchanged" : "uncertain";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" && intent.before === null ? "unchanged" : "uncertain";
  }
}
