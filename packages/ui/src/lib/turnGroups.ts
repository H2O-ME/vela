import type { ConversationRow, TurnHeaderRow } from "@vela/shared";

export interface TurnGroup {
  key: string;
  header?: TurnHeaderRow;
  rows: ConversationRow[];
}

/** 冷快照可能缺少轮头。补页后继续使用同一 turnId，避免重挂正文。 */
export function groupIntoTurns(rows: readonly ConversationRow[]): TurnGroup[] {
  const turns: TurnGroup[] = [];
  let current: TurnGroup | undefined;
  for (const row of rows) {
    const key = `turn:${row.turnId}`;
    if (row.kind === "turnHeader") {
      current = { key, header: row, rows: [] };
      turns.push(current);
    } else {
      // 续跑的模型输入只参与历史水合。即使快照窗口截掉轮头，也不占导航和气泡位。
      if (row.kind === "userInput" && !row.text && !row.attachments?.length) continue;
      if (current?.key !== key) {
        current = { key, rows: [] };
        turns.push(current);
      }
      current.rows.push(row);
    }
  }
  return turns;
}
