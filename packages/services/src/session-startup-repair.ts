import type { DatabaseSync } from "node:sqlite";
import { nowMs, type WireConversationRow } from "@vela/shared";
import { readRows } from "./sqlite-util.js";

/**
 * 启动时收口上次进程留下的"运行中"状态。
 *
 * Host 崩溃/被强杀时来不及写终态，数据库里会永久停在 running/prewarming。
 * 不重置的话，界面会把一个其实没在跑的会话显示成"正在执行"，
 * 而且再发消息会一直撞 session.busy。
 *
 * 对齐 ZCode v4 冷启动：不仅会话状态，**行也要收口**。旧实现只改
 * sessions.status，turnHeader 仍是 running、工具行仍是 inputStreaming；
 * 冷快照缺少活动 turn 时 UI 会把它们当成正在思考/正在执行，永远转圈。
 * 终态照 ZCode 用 `completedInterrupted`，工具行按"用户中断"收为
 * cancelled 并清掉 error（没有真实失败的证据，不伪造 red error）。
 *
 * 独立成模块：仓储文件已到行数上限，且这段逻辑只依赖 sqlite 连接，
 * 不需要访问仓储的其它状态。返回修复的会话数。
 */
export function resetInterruptedStatuses(
  sqlite: DatabaseSync,
  emitUpserted: (sessionId: string) => void,
): number {
  const staleRows = readRows<{
    session_id: string;
    row_id: number;
    payload: string;
  }>(
    sqlite,
    `SELECT session_id, row_id, payload FROM rows
     WHERE CASE WHEN json_valid(payload) THEN
          (kind = 'turnHeader' AND json_extract(payload, '$.state') = 'running')
       OR (kind = 'toolCall' AND json_extract(payload, '$.status') IN ('inputStreaming','pendingApproval','running'))
     ELSE 0 END`,
  );
  const interruptedSessions = readRows<{ id: string }>(
    sqlite,
    "SELECT id FROM sessions WHERE status IN ('running','prewarming')",
  );

  const sessionIds = new Set<string>([
    ...interruptedSessions.map((row) => row.id),
    ...staleRows.map((row) => row.session_id),
  ]);
  if (sessionIds.size === 0) return 0;

  const repairedAt = nowMs();
  const updateRow = sqlite.prepare(
    "UPDATE rows SET payload = ? WHERE session_id = ? AND row_id = ?",
  );
  const updateSession = sqlite.prepare(
    "UPDATE sessions SET status = 'completedInterrupted', updated_at = ? WHERE id = ?",
  );

  sqlite.exec("BEGIN IMMEDIATE");
  try {
    for (const row of staleRows) {
      let parsed: WireConversationRow;
      try {
        parsed = JSON.parse(row.payload) as WireConversationRow;
      } catch {
        // 读不懂的行保持原样交给 UI 的 unreadable 占位；不能因为一条坏行
        // 让整个 Host 启动失败。
        continue;
      }
      let next: WireConversationRow | null = null;
      if (parsed.kind === "turnHeader" && parsed.state === "running") {
        next = {
          ...parsed,
          state: "completedInterrupted",
          endedAt: parsed.endedAt ?? repairedAt,
        };
      } else if (
        parsed.kind === "toolCall" &&
        isOpenToolStatus(parsed.status)
      ) {
        next = {
          ...parsed,
          status: "cancelled",
          endedAt: parsed.endedAt ?? repairedAt,
          error: undefined,
        };
      }
      if (next !== null) {
        updateRow.run(JSON.stringify(next), row.session_id, row.row_id);
      }
    }
    for (const sessionId of sessionIds) {
      updateSession.run(repairedAt, sessionId);
    }
    sqlite.exec("COMMIT");
  } catch (error) {
    sqlite.exec("ROLLBACK");
    throw error;
  }

  // 启动修复同样是"会话变了"：订阅者（若已连接）应看到 completedInterrupted。
  for (const sessionId of sessionIds) emitUpserted(sessionId);
  return sessionIds.size;
}

function isOpenToolStatus(status: string): boolean {
  return (
    status === "inputStreaming" ||
    status === "pendingApproval" ||
    status === "running"
  );
}
