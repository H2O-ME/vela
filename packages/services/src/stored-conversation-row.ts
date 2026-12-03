import { displayConversationRowSchema, type ConversationRow } from "@vela/shared";

export interface SessionRowRecord {
  sessionId: string;
  rowId: number;
  turnId: string;
  kind: string;
  payload: string;
  createdAt: number;
}

export type StoredDisplayRow = Omit<SessionRowRecord, "sessionId">;
export const displayRowColumns = "row_id AS rowId, turn_id AS turnId, created_at AS createdAt, kind, payload";

export function decodeStoredRow(row: StoredDisplayRow): ConversationRow {
  try {
    const parsed = displayConversationRowSchema.safeParse(JSON.parse(row.payload));
    if (parsed.success) return parsed.data;
  } catch {
    // Even when the payload is damaged, SQLite columns still identify the row.
  }
  return {
    kind: "unreadable", sourceKind: row.kind, rowId: row.rowId,
    turnId: row.turnId, createdAt: row.createdAt,
  };
}
