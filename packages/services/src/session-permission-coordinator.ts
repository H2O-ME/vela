import type {
  PendingInteraction,
  PermissionDecision,
  PermissionOptionId,
  PermissionRuleValue,
  PermissionUpdate,
  SubagentInteractionOrigin,
} from "@vela/shared";
import { nowMs } from "@vela/shared";
import type { PermissionRequest as RuntimePermissionRequest } from "@vela/agent-core";
import type { SessionFramePublisher } from "./session-frame-publisher.js";
import type { SessionStateStore } from "./session-state.js";
import { buildPermissionOptions } from "./session-permission-options.js";
import { SessionExternalReads } from "./session-external-reads.js";
import { dirname } from "node:path";

/**
 * 权限交互协调器：把 runtime 里"挂起审批"的状态机拆成独立模块。
 *
 * 拆分的唯一原因是 `session-runtime.ts` 触到 600 行上限；行为、事件顺序与
 * 广播时机与原实现逐行一致（先投影行等待态、再登记交互、再广播）。
 * 状态所有权不变：pending 交互仍存 SessionStateStore，帧仍由
 * SessionFramePublisher 广播，runtime 仍是唯一调用方。
 */

/** runtime 侧正在执行的 turn 中与审批等待相关的投影/计时字段。 */
export interface PermissionTurnState {
  projection: {
    markToolRowWaitingApproval(toolCallId: string, interactionId: string): void;
    toolRowId(toolCallId: string): number | null;
  };
  permissionWaitMs: number;
  permissionWaitStartedAt: number | null;
}

export interface SessionPermissionCoordinatorDeps {
  state: SessionStateStore;
  frames: Pick<SessionFramePublisher, "broadcastState">;
  activeTurn(sessionId: string): PermissionTurnState | undefined;
  applySessionRules(sessionId: string, rules: readonly PermissionRuleValue[]): void;
}

export class SessionPermissionCoordinator {
  readonly externalReads = new SessionExternalReads();
  private readonly pendingCounts = new WeakMap<PermissionTurnState, number>();
  constructor(private readonly deps: SessionPermissionCoordinatorDeps) {}

  request(
    request: RuntimePermissionRequest,
    signal: AbortSignal,
  ): Promise<PermissionDecision> {
    if (signal.aborted) return Promise.resolve("deny");
    if (request.externalRead && this.externalReads.allows(request.sessionId, request.externalRead)) {
      return Promise.resolve("allow");
    }
    return new Promise<PermissionDecision>((resolve) => {
      const origin = request.origin;
      // 工时归属 = 真正执行工具的会话：子代理的请求在 broker 层已把
      // `sessionId` 改写成父会话（ZCode `createSubagentInteractionBroker`），
      // 但等待时长属于 child 那一轮（ZCode 在 child 的 tool executor 里计时）。
      const active = this.deps.activeTurn(
        origin?.childSessionId ?? request.sessionId,
      );
      // 审批等待起点：allow/deny/abort 任一路径收口时累加，
      // 最终从 turnHeader.activeMs 中扣除（ZCode 同一口径）。
      if (active) {
        this.pendingCounts.set(active, (this.pendingCounts.get(active) ?? 0) + 1);
        active.permissionWaitStartedAt ??= nowMs();
      }
      // 落点会话 = request.sessionId：子代理的请求已在 broker 层被改写成父会话，
      // 这里不再做第二次改写（ZCode 同约定：sessionId 只由离客户端最近的一层写）。
      let settled = false;
      const settle = (decision: PermissionDecision): void => {
        if (settled) return;
        settled = true;
        if (active) {
          const remaining = (this.pendingCounts.get(active) ?? 1) - 1;
          if (remaining > 0) this.pendingCounts.set(active, remaining);
          else {
            this.pendingCounts.delete(active);
            if (active.permissionWaitStartedAt !== null) {
              active.permissionWaitMs += Math.max(0, nowMs() - active.permissionWaitStartedAt);
              active.permissionWaitStartedAt = null;
            }
          }
        }
        this.deps.state.deletePending(request.requestId);
        signal.removeEventListener("abort", onAbort);
        this.broadcast(request.sessionId);
        resolve(decision);
      };
      const onAbort = (): void => settle("deny");
      signal.addEventListener("abort", onAbort, { once: true });

      // 先投影行的等待态再登记交互："等待授权"与审批条必须同一时刻出现
      //（对齐 ZCode `onPermissionRequested`；结束后由 ToolCallStarted 推进到 running）。
      active?.projection.markToolRowWaitingApproval(request.toolCallId, request.requestId);

      const interaction: PendingInteraction = {
        interactionId: request.requestId,
        kind: "permission",
        // 子代理的审批挂在父会话上，但工具行在 child 会话里（Vela 不把 child
        // 的工具行镜像到父对话，见 AGENTS 第 23 条），父会话没有可锚定的行。
        anchorRowId:
          origin === undefined
            ? (active?.projection.toolRowId(request.toolCallId) ?? null)
            : null,
        createdAt: nowMs(),
        // 子代理派生的请求在父会话里展示，带来源标注（ZCode
        // `buildSubagentInteractionOrigin` 同职责）；普通请求不带该字段。
        ...(origin ? { origin } : {}),
        payload: {
          kind: "permission",
          toolCallId: request.toolCallId,
          toolName: request.toolName,
          summary: request.reason,
          detail: request.input,
          ...(request.externalRead ? { externalRead: request.externalRead } : {}),
          // 审批选项由 Host 生成（含"本会话始终允许"的规则粒度），
          // UI 只按 optionId 渲染标签（ZCode `request.options` 同职责）。
          options: buildPermissionOptions(request),
        },
      };

      this.deps.state.addPending({
        sessionId: request.sessionId,
        interaction,
        resolve: settle,
      });
      this.broadcast(request.sessionId);
    });
  }

  /**
   * 回应用户裁决。
   *
   * `sessionPermissionUpdates` 是"本会话始终允许"的协议表达（照 ZCode
   * `sessionPermissionUpdates`）：裁决仍是 `allow`，额外规则由 broker 记住。
   * 只有 allow 行为会生效 —— deny/ask 的会话规则属于策略层，当前没有消费方。
   */
  respond(
    sessionId: string,
    interactionId: string,
    decision: PermissionDecision,
    sessionPermissionUpdates: readonly PermissionUpdate[] = [],
    optionId?: PermissionOptionId,
  ): void {
    const pending = this.deps.state.getPending(interactionId);
    // 按会话校验：interactionId 全局唯一，但调用方仍必须证明它属于该会话，
    // 避免一个窗口代答另一个会话的授权请求。
    if (!pending || pending.sessionId !== sessionId) {
      throw new Error("permission.not-found");
    }

    const { payload } = pending.interaction;
    if (optionId && !payload.options.some((option) => option.optionId === optionId)) {
      throw new Error("permission.invalid-option");
    }
    if (optionId && (optionId === "deny") !== (decision === "deny")) {
      throw new Error("permission.invalid-option");
    }
    if (payload.externalRead) {
      if (sessionPermissionUpdates.length) throw new Error("permission.invalid-option");
      if (decision === "allow" && (optionId === "allowReadFile" || optionId === "allowReadDirectory")) {
        const target = payload.externalRead;
        this.externalReads.grant(sessionId, {
          kind: optionId === "allowReadFile" ? "file" : "directory",
          path: optionId === "allowReadDirectory" && target.kind === "file" ? dirname(target.path) : target.path,
        });
      }
      pending.resolve(decision);
      return;
    }
    const allowRules = sessionPermissionUpdates.flatMap((update) =>
      update.behavior === "allow" ? update.rules : [],
    );
    if (decision === "allow" && allowRules.length > 0) {
      // Only rules the Host actually offered may outlive this prompt.
      const options = optionId ? payload.options.filter((option) => option.optionId === optionId) : payload.options;
      const offered = options.flatMap((option) =>
        option.permissionUpdates?.flatMap((update) => update.rules) ?? []);
      if (!allowRules.every((rule) => offered.some((item) =>
        item.toolName === rule.toolName && item.ruleContent === rule.ruleContent))) {
        throw new Error("permission.invalid-option");
      }
      // 规则记在 `pending.sessionId` 上：子代理请求在 broker 层已被改写成父会话
      // （ZCode `createSubagentInteractionBroker`），而 ZCode 的 sessionRules 也挂在
      // **父子共享**的 PermissionService 上（child runtime 继承父的权限服务）。
      // 记到 child 会话 id 会让"本会话始终允许"对后续请求完全失效。
      this.deps.applySessionRules(pending.sessionId, allowRules);
    }
    pending.resolve(decision);
  }

  /** 中止/删除会话时撤销全部挂起交互：不撤销会让审批条永远挂着、输入框禁用。
   *  撤销通过状态 patch 下发，不需要额外通知通道。
   *  子代理的审批挂在父会话上，因此父会话取消/删除时也要连带撤销——
   *  否则 child 轮已经结束、父会话还留着一条永远无法满足的审批。 */
  resolveAll(sessionId: string, decision: PermissionDecision): void {
    for (const entry of this.deps.state.pendingEntriesFor(sessionId)) {
      entry.resolve(decision);
    }
    // 反向：这条会话自己作为 child 挂在父会话上的交互（删除 child 会话时用）。
    for (const entry of this.deps.state.pendingEntriesWithOrigin(
      sessionId,
    )) {
      entry.resolve(decision);
    }
  }

  /** A finished parent turn must leave the requests of its still-running children available. */
  resolveTurn(sessionId: string): void {
    for (const entry of this.deps.state.pendingEntriesFor(sessionId)) {
      if (!entry.interaction.origin) entry.resolve("deny");
    }
    for (const entry of this.deps.state.pendingEntriesWithOrigin(sessionId)) entry.resolve("deny");
  }

  private broadcast(sessionId: string): void {
    this.deps.frames.broadcastState(sessionId, {
      pendingInteractions: this.deps.state.pendingInteractionsFor(sessionId),
    });
  }
}
