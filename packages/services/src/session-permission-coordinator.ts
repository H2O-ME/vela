import type {
  PendingInteraction,
  PermissionDecision,
  PermissionRuleValue,
  PermissionUpdate,
} from "@vela/shared";
import { nowMs } from "@vela/shared";
import type { PermissionRequest as RuntimePermissionRequest } from "@vela/agent-core";
import type { SessionFramePublisher } from "./session-frame-publisher.js";
import type { SessionStateStore } from "./session-state.js";
import { buildPermissionOptions } from "./session-permission-options.js";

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
  frames: SessionFramePublisher;
  activeTurn(sessionId: string): PermissionTurnState | undefined;
  applySessionRules(sessionId: string, rules: readonly PermissionRuleValue[]): void;
}

export class SessionPermissionCoordinator {
  constructor(private readonly deps: SessionPermissionCoordinatorDeps) {}

  request(
    request: RuntimePermissionRequest,
    signal: AbortSignal,
  ): Promise<PermissionDecision> {
    return new Promise<PermissionDecision>((resolve) => {
      const active = this.deps.activeTurn(request.sessionId);
      // 审批等待起点：allow/deny/abort 任一路径收口时累加，
      // 最终从 turnHeader.activeMs 中扣除（ZCode 同一口径）。
      if (active !== undefined && active.permissionWaitStartedAt === null) {
        active.permissionWaitStartedAt = nowMs();
      }
      const settle = (decision: PermissionDecision): void => {
        if (active !== undefined && active.permissionWaitStartedAt !== null) {
          active.permissionWaitMs += Math.max(0, nowMs() - active.permissionWaitStartedAt);
          active.permissionWaitStartedAt = null;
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
        anchorRowId: active?.projection.toolRowId(request.toolCallId) ?? null,
        createdAt: nowMs(),
        payload: {
          kind: "permission",
          toolCallId: request.toolCallId,
          toolName: request.toolName,
          summary: request.reason,
          detail: request.input,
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
  ): void {
    const pending = this.deps.state.getPending(interactionId);
    // 按会话校验：interactionId 全局唯一，但调用方仍必须证明它属于该会话，
    // 避免一个窗口代答另一个会话的授权请求。
    if (!pending || pending.sessionId !== sessionId) {
      throw new Error("permission.not-found");
    }

    const allowRules = sessionPermissionUpdates.flatMap((update) =>
      update.behavior === "allow" ? update.rules : [],
    );
    if (allowRules.length > 0) {
      this.deps.applySessionRules(pending.sessionId, allowRules);
    }
    pending.resolve(decision);
  }

  /** 中止/删除会话时撤销全部挂起交互：不撤销会让审批条永远挂着、输入框禁用。
   *  撤销通过状态 patch 下发，不需要额外通知通道。 */
  resolveAll(sessionId: string, decision: PermissionDecision): void {
    for (const entry of this.deps.state.pendingEntriesFor(sessionId)) {
      this.deps.state.deletePending(entry.interaction.interactionId);
      entry.resolve(decision);
    }
  }

  private broadcast(sessionId: string): void {
    this.deps.frames.broadcastState(sessionId, {
      pendingInteractions: this.deps.state.pendingInteractionsFor(sessionId),
    });
  }
}
