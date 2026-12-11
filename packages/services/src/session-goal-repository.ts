import type { DatabaseSync } from "node:sqlite";
import {
  createId,
  nowMs,
  type GoalState,
  type GoalStatus,
  type GoalVerification,
  type GoalIterationState,
} from "@vela/shared";
import { readRow, transaction } from "./sqlite-util.js";

/**
 * 会话目标仓储（照 ZCode `sqlite-session-store.ts` 的目标表子集）。
 *
 * 一行 = 一个会话的当前目标。`setTarget` 整行替换（新目标换 `target_id`），
 * `pause/resume` 只改状态列，`clear` 删除行。跑动记账三件套
 * （start/heartbeat/finish）与 `accountUsage` 同 ZCode 的
 * `accountTargetTurnCompletion` / `startTargetTurnAccounting` 分工：
 * 轮开始记跑动起点、轮尾累加 token 与用时。
 */
export class SessionGoalRepository {
  constructor(private readonly sqlite: DatabaseSync) {}

  read(sessionId: string): GoalState | null {
    const row = readRow<GoalDbRow>(
      this.sqlite,
      "SELECT * FROM session_goals WHERE session_id = ?",
      sessionId,
    );
    return row ? toGoalState(row) : null;
  }

  /** 整行替换为新目标（`/goal <objective>` 与 `replace` 共用；新 `target_id`，计数归零）。 */
  setTarget(input: {
    sessionId: string;
    objective: string;
    status?: GoalStatus;
    tokenBudget?: number | null;
  }): GoalState {
    return transaction(this.sqlite, () => {
      const now = nowMs();
      const targetId = createId("evt");
      const status = input.status ?? "active";
      const tokenBudget = input.tokenBudget ?? null;
      this.sqlite
        .prepare(
          `INSERT INTO session_goals
           (session_id, target_id, objective, summary_title, summary_hidden, status,
            iteration, time_used_seconds, tokens_used, token_budget,
            active_run_started_at_ms, iterations, verifications, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
           ON CONFLICT (session_id) DO UPDATE SET
             target_id = excluded.target_id,
             objective = excluded.objective,
             summary_title = NULL,
             summary_hidden = 0,
             status = excluded.status,
             iteration = 1,
             time_used_seconds = 0,
             tokens_used = 0,
             token_budget = excluded.token_budget,
             active_run_started_at_ms = NULL,
             iterations = '[]',
             verifications = '[]',
             updated_at = excluded.updated_at`,
        )
        .run(
          input.sessionId,
          targetId,
          input.objective,
          null,
          0,
          status,
          1,
          0,
          0,
          tokenBudget,
          null,
          "[]",
          "[]",
          now,
        );
      const saved = this.read(input.sessionId);
      if (!saved) throw new Error("goal.set-failed");
      return saved;
    });
  }

  /** 只改状态列（pause/resume/verifying/终态）；目标不存在返回 null。 */
  updateStatus(sessionId: string, status: GoalStatus): GoalState | null {
    return transaction(this.sqlite, () => {
      const result = this.sqlite
        .prepare("UPDATE session_goals SET status = ?, updated_at = ? WHERE session_id = ?")
        .run(status, nowMs(), sessionId);
      if (!result.changes) return null;
      return this.read(sessionId);
    });
  }

  /** 删除当前目标；返回是否真的删掉了行（ZCode `clearTarget` 同语义）。 */
  clear(sessionId: string): boolean {
    const result = this.sqlite
      .prepare("DELETE FROM session_goals WHERE session_id = ?")
      .run(sessionId);
    return result.changes > 0;
  }

  /** 轮开始记跑动起点（ZCode `startTargetRun`）。目标已换或非 active 时不落。 */
  startRun(input: {
    sessionId: string;
    targetId: string;
    startedAtMs: number;
  }): GoalState | null {
    return transaction(this.sqlite, () => {
      const current = this.read(input.sessionId);
      if (!current || current.targetId !== input.targetId || current.status !== "active") {
        return current;
      }
      this.sqlite
        .prepare(
          "UPDATE session_goals SET active_run_started_at_ms = ?, updated_at = ? WHERE session_id = ?",
        )
        .run(input.startedAtMs, nowMs(), input.sessionId);
      return this.read(input.sessionId);
    });
  }

  /**
   * 轮尾记账：累加 token 与用时、清除跑动起点、可选落终态（ZCode `finishTargetRun`）。
   * `status` 只在验证结论落终态时给；普通续跑轮结束只清跑动起点，状态保持 active。
   */
  finishRun(input: {
    sessionId: string;
    targetId: string;
    tokensUsedDelta?: number;
    timeUsedSecondsDelta?: number;
    status?: GoalStatus;
  }): GoalState | null {
    return transaction(this.sqlite, () => {
      const current = this.read(input.sessionId);
      if (!current || current.targetId !== input.targetId) return current;
      const status = input.status ?? current.status;
      this.sqlite
        .prepare(
          `UPDATE session_goals SET
             tokens_used = tokens_used + ?,
             time_used_seconds = time_used_seconds + ?,
             active_run_started_at_ms = NULL,
             status = ?,
             updated_at = ?
           WHERE session_id = ?`,
        )
        .run(
          Math.max(0, Math.trunc(input.tokensUsedDelta ?? 0)),
          Math.max(0, Math.trunc(input.timeUsedSecondsDelta ?? 0)),
          status,
          nowMs(),
          input.sessionId,
        );
      return this.read(input.sessionId);
    });
  }

  /** 追记一条验证记录并推进迭代计数（ZCode `recordTargetVerification` 的 Vela 子集）。 */
  recordVerification(input: {
    sessionId: string;
    targetId: string;
    verification: GoalVerification;
    iteration: number;
  }): GoalState | null {
    return transaction(this.sqlite, () => {
      const current = this.read(input.sessionId);
      if (!current || current.targetId !== input.targetId) return current;
      const verifications = [...current.verifications, input.verification];
      this.sqlite
        .prepare(
          "UPDATE session_goals SET verifications = ?, iteration = ?, updated_at = ? WHERE session_id = ?",
        )
        .run(
          JSON.stringify(verifications),
          input.iteration,
          nowMs(),
          input.sessionId,
        );
      return this.read(input.sessionId);
    });
  }

  /** 覆盖迭代计划快照（TodoWrite 形状的计划项随 goal 推进时落库）。 */
  upsertIteration(input: {
    sessionId: string;
    targetId: string;
    iteration: GoalIterationState;
  }): GoalState | null {
    return transaction(this.sqlite, () => {
      const current = this.read(input.sessionId);
      if (!current || current.targetId !== input.targetId) return current;
      const iterations = current.iterations.filter(
        (item) => item.iteration !== input.iteration.iteration,
      );
      iterations.push(input.iteration);
      iterations.sort((a, b) => a.iteration - b.iteration);
      this.sqlite
        .prepare("UPDATE session_goals SET iterations = ?, updated_at = ? WHERE session_id = ?")
        .run(JSON.stringify(iterations), nowMs(), input.sessionId);
      return this.read(input.sessionId);
    });
  }

  /** 标记摘要已隐藏（ZCode `summaryHidden`：完成后下一条真实输入隐藏摘要，不删历史）。 */
  setSummaryHidden(sessionId: string): void {
    this.sqlite
      .prepare("UPDATE session_goals SET summary_hidden = 1, updated_at = ? WHERE session_id = ?")
      .run(nowMs(), sessionId);
  }

  /**
   * 启动收口：上个进程死掉时残留的跑动起点不代表还在跑。
   * `active` 且有跑动起点 → paused（ZCode 冷恢复同规则：显式 resume 才能再续）。
   */
  recoverInterruptedRuns(): number {
    const result = this.sqlite
      .prepare(
        `UPDATE session_goals
         SET status = 'paused', active_run_started_at_ms = NULL, updated_at = ?
         WHERE status = 'active' AND active_run_started_at_ms IS NOT NULL`,
      )
      .run(nowMs());
    return Number(result.changes);
  }

  removeSession(sessionId: string): void {
    this.sqlite.prepare("DELETE FROM session_goals WHERE session_id = ?").run(sessionId);
  }
}

interface GoalDbRow {
  session_id: string;
  target_id: string;
  objective: string;
  summary_title: string | null;
  summary_hidden: number;
  status: string;
  iteration: number;
  time_used_seconds: number;
  tokens_used: number;
  token_budget: number | null;
  active_run_started_at_ms: number | null;
  iterations: string;
  verifications: string;
  updated_at: number;
}

function parseJsonArray<T>(raw: string): T[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function toGoalState(row: GoalDbRow): GoalState {
  return {
    ...(row.summary_hidden === 1 ? { summaryHidden: true } : {}),
    targetId: row.target_id,
    objective: row.objective,
    summaryTitle: row.summary_title,
    timeUsedSeconds: row.time_used_seconds,
    activeRunStartedAtMs: row.active_run_started_at_ms,
    tokensUsed: row.tokens_used,
    tokenBudget: row.token_budget,
    status: row.status as GoalState["status"],
    iteration: row.iteration,
    verifications: parseJsonArray<GoalVerification>(row.verifications),
    iterations: parseJsonArray<GoalIterationState>(row.iterations),
  };
}
