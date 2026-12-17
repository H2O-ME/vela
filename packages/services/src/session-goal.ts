import {
  formatGoalChanged,
  formatGoalContinuationPrompt,
  formatGoalCompletionVerificationPrompt,
  formatGoalSummary,
  goalVerificationOutputSchema,
  nowMs,
  type GoalAction,
  type GoalResult,
  type GoalState,
  type GoalVerification,
  type GoalVerificationOutput,
  type TodoItem,
} from "@vela/shared";
import type { ModelProvider } from "@vela/agent-core";
import type { SessionRepository } from "./session-repository.js";
import type { HydratedChatHistory } from "./session-turn-input.js";
import { createServiceLogger } from "./service-logger.js";

/**
 * 会话目标编排（照 ZCode `session/goal` 路径的 Vela 子集）。
 *
 * 为什么单独成文件：runtime 已到行数上限，且 Goal 的状态机（准入→写入→续跑
 * →验证→记账）有自己完整的一条链，混在 `SessionRuntime` 里两边都读不清。
 * 本类只持有 Goal 状态所有权（仓储读写 + 续跑防重入），开轮与行写入仍走
 * runtime 的 `launchTurn`，本类不认识帧通道——广播由 runtime 在调用前后做。
 *
 * 逐条对齐 ZCode `server-operations.ts` 的 `goalSession`：
 * - 除 `pause` 外运行中拒绝（`ensureNoActiveTurn`）；
 * - 会续跑的 `set/replace/resume` 先做模型准入，通过后才写目标状态
 *   （修复依据见 ZCode 注释：先写 active 再准入失败会留下无人续跑的假激活）；
 * - `pause` 可打断当前轮：先落 paused 再 abort（abort 回调里不再续跑）；
 * - 续跑走后台 `continueActiveTarget`：验证未通过才起下一轮，
 *   `yieldToPendingCommands` 语义由 runtime 的「队列优先」保证
 *   （`queue.afterTurn` 先于本类续跑，见 executeTurn 轮尾顺序）。
 *
 * 与 ZCode 的差异（据实裁剪，偏离见 docs/zcode-deviations.md）：
 * - 无 plan 模式：`canContinue` 只看「是否已有活跃轮」，没有 plan 分支；
 * - 无 tokenBudget 入口：`/goal` 不解析预算参数，`tokenBudget` 恒 null
 *   （协议字段保留，格式化函数已按 null 渲染 `none/unbounded`）；
 * - verifier 是同模型的一次纯文本请求（无工具），ZCode 的独立 verifier
 *   模型通道在 Vela 没有对应能力，复用会话模型是可接受的宿主化。
 */

export interface SessionGoalDeps {
  sessions: SessionRepository;
  /** 判断会话当前是否有活跃轮（runtime 的 activeTurns 是唯一权威）。 */
  isRunning(sessionId: string): boolean;
  /** 中断当前轮（runtime.abortCurrentTurn 的窄接口；pause 用）。 */
  abortTurn(sessionId: string): void;
  /** 首轮显示用户命令，自动续跑只交付模型输入。轮结束后由 runtime 触发下一次验证。 */
  launchContinuation(sessionId: string, modelInput: string, goalTargetId: string, displayText?: string): void;
  /**
   * 取 verifier 用的 provider（会话当前模型）。返回 null = 模型不可用，
   * 调用方据此在状态写入前拒绝（准入）。
   */
  resolveVerifierProvider(sessionId: string): ModelProvider | null;
  /** 取会话历史水合（验证请求的证据来源；与普通轮同一条 hydrate 链）。 */
  hydrateHistory(sessionId: string): Promise<HydratedChatHistory>;
  /** 目标状态变化后广播 `goal` 键（runtime 负责推进 seq）。 */
  onGoalChanged(sessionId: string, goal: GoalState | null): void;
}

/** 解析 verifier 回复：只认严格 JSON 对象，失败返回 null（调用方记 failed）。 */
export function parseGoalVerificationOutput(
  text: string,
): GoalVerificationOutput | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = goalVerificationOutputSchema.safeParse(
      JSON.parse(text.slice(start, end + 1)) as unknown,
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export class SessionGoalManager {
  private readonly logger = createServiceLogger("vela-goal");
  /** 正在续跑验证/续轮的会话：防并发续跑叠加（ZCode activeAbortController 锁的对应物）。 */
  private readonly continuations = new Set<string>();

  constructor(private readonly deps: SessionGoalDeps) {}

  /** 当前目标投影（快照 `goal` 键的来源；无目标返回 null）。 */
  goalFor(sessionId: string): GoalState | null {
    return this.deps.sessions.goals.read(sessionId);
  }

  /**
   * 目标管理入口（`/goal` 命令的服务端实现）。
   *
   * 同步拒绝走抛错（RPC 边界转错误回包）；「没有目标可暂停」这类是正常
   * 结果而非错误，用 `response` 文本表达（ZCode 同纪律）。
   */
  async goalSession(input: {
    sessionId: string;
    action: GoalAction;
    objective?: string;
  }): Promise<GoalResult> {
    const { sessionId, action } = input;
    if (!this.deps.sessions.findById(sessionId)) {
      throw new Error("session.not-found");
    }
    const running = this.deps.isRunning(sessionId);
    // pause 是控制面命令：必须能打断当前轮；其余动作运行中一律拒绝，
    // 否则会绕过输入队列污染正在执行的 turn（ZCode 同判定）。
    if (action !== "pause" && running) {
      throw new Error("goal.active-turn");
    }

    if (action === "show") {
      return { response: formatGoalSummary(this.goalFor(sessionId)), startedTurn: false };
    }

    if (action === "pause") {
      const target = this.deps.sessions.goals.updateStatus(sessionId, "paused");
      if (!target) {
        return { response: "No goal to pause.", startedTurn: false };
      }
      // 先落 paused 再 abort：abort 收口时读到的已是 paused，不会再触发续跑。
      this.deps.onGoalChanged(sessionId, target);
      if (running) this.deps.abortTurn(sessionId);
      this.logger.info("goal paused", { sessionId, targetId: target.targetId });
      return { response: "", startedTurn: false };
    }

    if (action === "clear") {
      const cleared = this.deps.sessions.goals.clear(sessionId);
      this.deps.onGoalChanged(sessionId, null);
      return {
        response: cleared ? "Goal cleared." : "No goal to clear.",
        startedTurn: false,
      };
    }

    if (action === "resume") {
      const existing = this.goalFor(sessionId);
      if (!existing) {
        return { response: "No goal to resume.", startedTurn: false };
      }
      // 模型准入先于状态写入：准入失败时目标保持 paused 原样。
      this.assertModelAvailable(sessionId);
      const target = this.deps.sessions.goals.updateStatus(sessionId, "active");
      if (!target) {
        return { response: "No goal to resume.", startedTurn: false };
      }
      this.deps.onGoalChanged(sessionId, target);
      return this.continueAfterChange(sessionId, target, "Goal resumed");
    }

    // set / replace
    const objective = input.objective?.trim() ?? "";
    if (objective.length === 0) {
      return {
        response:
          action === "replace"
            ? "Usage: /goal replace <objective>"
            : "Usage: /goal <objective>",
        startedTurn: false,
      };
    }
    const replacesExisting = action === "replace" || this.goalFor(sessionId) !== null;
    const target = this.setTarget(sessionId, objective);
    return this.continueAfterChange(
      sessionId, target, replacesExisting ? "Goal replaced" : "Goal active",
      `/goal ${action === "replace" ? "replace " : ""}${objective}`,
    );
  }

  /** 命令进入执行态才切换目标，排队时不能提前干扰当前轮。 */
  setTarget(sessionId: string, objective: string): GoalState {
    this.assertModelAvailable(sessionId);
    const target = this.deps.sessions.goals.setTarget({ sessionId, objective, status: "active" });
    this.deps.onGoalChanged(sessionId, target);
    return target;
  }

  /**
   * 续跑一轮（ZCode `continueActiveTargetLoop` 的单轮子集）：防重入后
   * 先验证、未通过才起轮。验证通过落终态 `verified`，不通过带 nextAction
   * 起下一轮；没有 nextAction 的失败（verifier 自身失败）不起轮——
   * 那是内部错误不是「下一步工作」，自动续跑会变成无限迭代。
   */
  async continueActiveTarget(sessionId: string): Promise<boolean> {
    if (this.continuations.has(sessionId)) return false;
    const target = this.goalFor(sessionId);
    if (!target || target.status !== "active") return false;
    if (this.deps.isRunning(sessionId)) return false;

    this.continuations.add(sessionId);
    try {
      const verification = await this.verifyActiveTarget(sessionId, target);
      // 验证期间目标可能被 pause/clear/replace：重读后以最新状态为准。
      const latest = this.goalFor(sessionId);
      if (!latest || latest.status !== "active" || latest.targetId !== target.targetId || this.deps.isRunning(sessionId)) {
        return false;
      }
      if (verification.passed) {
        this.deps.sessions.goals.updateStatus(sessionId, "verified");
        this.deps.onGoalChanged(sessionId, this.goalFor(sessionId));
        this.logger.info("goal verified", { sessionId, targetId: target.targetId });
        return false;
      }
      if (!verification.nextAction?.trim()) {
        this.logger.warn("goal continuation skipped: verifier gave no next action", {
          sessionId,
          targetId: target.targetId,
          reason: verification.reason,
        });
        return false;
      }
      const prompt = formatGoalContinuationPrompt(latest, verification);
      this.deps.launchContinuation(sessionId, prompt, latest.targetId);
      return true;
    } finally {
      this.continuations.delete(sessionId);
    }
  }

  /**
   * 一轮普通执行收尾的记账（ZCode `accountTargetTurnCompletion`）：
   * 累加 token 与用时、清跑动起点。轮开始时由 `noteTurnStarted` 记起点。
   * outcome 为中断时目标强制 paused（`stopPausesActiveGoalTarget`）——
   * 用户 Stop 后不能靠「当前轮是续跑轮」把目标又悄悄续上。
   */
  accountTurnCompletion(input: {
    sessionId: string;
    targetId: string;
    startedAtMs: number;
    tokensUsedDelta: number;
    interrupted: boolean;
  }): void {
    const goals = this.deps.sessions.goals;
    const seconds = Math.max(0, Math.ceil((nowMs() - input.startedAtMs) / 1000));
    const saved = goals.finishRun({
      sessionId: input.sessionId,
      targetId: input.targetId,
      tokensUsedDelta: input.tokensUsedDelta,
      timeUsedSecondsDelta: seconds,
      ...(input.interrupted ? { status: "paused" as const } : {}),
    });
    if (saved) this.deps.onGoalChanged(input.sessionId, saved);
  }

  /** 目标的计划按迭代整体替换，迟到的上一目标不能改写当前目标。 */
  recordPlan(sessionId: string, targetId: string, todos: readonly TodoItem[]): GoalState | null {
    const goal = this.goalFor(sessionId);
    if (!goal || goal.targetId !== targetId || goal.status !== "active") return null;
    return this.deps.sessions.goals.upsertIteration({
      sessionId, targetId,
      iteration: {
        iteration: goal.iteration,
        updatedAt: nowMs(),
        items: todos.map((todo, index) => ({
          id: `${goal.iteration}:${index}`, content: todo.content,
          status: todo.status === "in_progress" ? "inProgress" : todo.status,
        })),
      },
    });
  }

  /** 轮开始记跑动起点：只对仍 active 且身份未变的目标落账（ZCode `startTargetRun`）。 */
  noteTurnStarted(sessionId: string, targetId: string, startedAtMs: number): void {
    const saved = this.deps.sessions.goals.startRun({
      sessionId,
      targetId,
      startedAtMs,
    });
    if (saved?.activeRunStartedAtMs === startedAtMs) {
      this.deps.onGoalChanged(sessionId, saved);
    }
  }

  /** 会话删除：同步删目标行（purge 事务里同时清，这里是 runtime forget 的兜底）。 */
  forget(sessionId: string): void {
    this.continuations.delete(sessionId);
    this.deps.sessions.goals.removeSession(sessionId);
  }

  clear(): void {
    this.continuations.clear();
  }

  // ── 内部 ────────────────────────────────────────────────────────────────

  private assertModelAvailable(sessionId: string): void {
    if (!this.deps.resolveVerifierProvider(sessionId)) {
      throw new Error("goal.model-unavailable");
    }
  }

  private continueAfterChange(
    sessionId: string,
    target: GoalState,
    title: string,
    displayText?: string,
  ): GoalResult {
    // ZCode target.ts：首次执行没有可验证的成果。只有轮结束后才请求完成验证。
    this.deps.launchContinuation(sessionId, formatGoalContinuationPrompt(target), target.targetId, displayText);
    return { response: formatGoalChanged(title, target), startedTurn: true };
  }

  private async verifyActiveTarget(
    sessionId: string,
    target: GoalState,
  ): Promise<GoalVerificationOutput> {
    const provider = this.deps.resolveVerifierProvider(sessionId);
    if (!provider) {
      return { passed: false, reason: "model unavailable", nextAction: "" };
    }
    const verifying = this.deps.sessions.goals.updateStatus(sessionId, "verifying");
    if (verifying) this.deps.onGoalChanged(sessionId, verifying);
    const abort = new AbortController();
    const check = setTimeout(() => abort.abort(), 120_000);
    try {
      const history = await this.deps.hydrateHistory(sessionId);
      let text = "";
      for await (const event of provider.streamChat({
        systemPrompt: formatGoalCompletionVerificationPrompt(target),
        messages: [...history.messages, { role: "user", content: "Verify now. Reply with only the JSON object." }],
        tools: [],
        signal: abort.signal,
      })) {
        if (event.type === "text.delta") text += event.text;
      }
      const current = this.goalFor(sessionId);
      if (current?.targetId !== target.targetId || current.status !== "verifying") {
        return { passed: false, reason: "goal changed" };
      }
      const parsed = parseGoalVerificationOutput(text);
      if (!parsed) {
        this.recordVerification(sessionId, target, {
          passed: false,
          reason: "verifier output unparseable",
          nextAction: "",
        });
        return { passed: false, reason: "verifier output unparseable", nextAction: "" };
      }
      this.recordVerification(sessionId, target, parsed);
      return parsed;
    } catch (error) {
      this.logger.warn("goal verification failed", {
        sessionId,
        targetId: target.targetId,
        error: error instanceof Error ? error.message : String(error),
      });
      return { passed: false, reason: "verifier request failed", nextAction: "" };
    } finally {
      // 验证结束恢复 active（终态由 continueActiveTarget 落 verified；
      // 这里只把中间态收回去，避免进程死在 verifying）。
      clearTimeout(check);
      const current = this.goalFor(sessionId);
      if (current?.status === "verifying" && current.targetId === target.targetId) {
        const active = this.deps.sessions.goals.updateStatus(sessionId, "active");
        if (active) this.deps.onGoalChanged(sessionId, active);
      }
    }
  }

  private recordVerification(
    sessionId: string,
    target: GoalState,
    output: GoalVerificationOutput,
  ): void {
    const verification: GoalVerification = {
      iteration: target.iteration,
      outcome: output.passed ? "pass" : "notSatisfied",
      at: nowMs(),
      anchorRowId: null,
      ...(output.reason ? { reason: output.reason } : {}),
      ...(output.nextAction ? { nextAction: output.nextAction } : {}),
    };
    const saved = this.deps.sessions.goals.recordVerification({
      sessionId,
      targetId: target.targetId,
      verification,
      iteration: target.iteration + 1,
    });
    if (saved) this.deps.onGoalChanged(sessionId, saved);
  }
}
