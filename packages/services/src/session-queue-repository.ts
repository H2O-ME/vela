import type { DatabaseSync } from "node:sqlite";
import { queueItemSchema, type QueueItem } from "@vela/shared";
import { readRows, transaction } from "./sqlite-util.js";

export class SessionQueueRepository {
  constructor(private readonly sqlite: DatabaseSync) {}

  /** No userInput row was committed for the remaining entries, including interrupted handoffs. */
  recover(): string[] {
    return transaction(this.sqlite, () => {
      this.sqlite.exec("UPDATE session_input_queue SET state = 'queued' WHERE state <> 'queued'");
      return readRows<{ session_id: string }>(this.sqlite, "SELECT DISTINCT session_id FROM session_input_queue")
        .map((row) => row.session_id);
    });
  }

  items(sessionId: string): QueueItem[] {
    const rows = readRows<{ payload: string; state: string }>(this.sqlite, `
      SELECT payload, state FROM session_input_queue
      WHERE session_id = ? AND state <> 'starting' ORDER BY position, rowid
    `, sessionId);
    return rows.map(({ payload, state }) => queueItemSchema.parse({ ...JSON.parse(payload), state }));
  }

  /** Replace the visible ordering while retaining any turn awaiting its first durable user row. */
  replace(sessionId: string, items: readonly QueueItem[], starting?: QueueItem): void {
    transaction(this.sqlite, () => {
      this.sqlite.prepare("DELETE FROM session_input_queue WHERE session_id = ? AND state <> 'starting'").run(sessionId);
      const insert = this.sqlite.prepare(`INSERT INTO session_input_queue
        (session_id, queue_item_id, position, state, payload) VALUES (?, ?, ?, ?, ?)`);
      if (starting) insert.run(sessionId, starting.queueItemId, -1, "starting", JSON.stringify(starting));
      items.forEach((item, index) => insert.run(sessionId, item.queueItemId, index, item.state, JSON.stringify(item)));
    });
  }

  /** Called inside the same transaction as the corresponding userInput row. */
  consume(sessionId: string, queueItemId: string): void {
    const result = this.sqlite.prepare(`DELETE FROM session_input_queue
      WHERE session_id = ? AND queue_item_id = ? AND state = 'starting'`).run(sessionId, queueItemId);
    if (!result.changes) throw new Error("queue.handoff-not-found");
  }

  restore(sessionId: string, queueItemId: string): boolean {
    return transaction(this.sqlite, () => {
      const result = this.sqlite.prepare(`UPDATE session_input_queue SET state = 'queued', position = -1
        WHERE session_id = ? AND queue_item_id = ? AND state = 'starting'`).run(sessionId, queueItemId);
      if (!result.changes) return false;
      this.sqlite.prepare("UPDATE session_input_queue SET state = 'queued' WHERE session_id = ? AND state = 'promoting'").run(sessionId);
      return true;
    });
  }

  forget(sessionId: string): void {
    this.sqlite.prepare("DELETE FROM session_input_queue WHERE session_id = ?").run(sessionId);
  }
}
