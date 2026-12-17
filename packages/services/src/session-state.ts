import type {
  ApprovalInboxSnapshot,
  PendingApprovalRef,
  PendingInteraction,
  PermissionDecision,
  SessionUsageState,
} from "@vela/shared";
import { Emitter, type Event } from "@vela/rpc";
import { emptySessionUsage } from "@vela/shared";

/**
 * 会话运行时的内存状态。
 *
 * 从 `session-runtime.ts` 拆出（文件超过 600 行上限），职责单一：
 * - 挂起的权限交互（`pendingInteractions` 的权威来源）；
 * - 过程内累计用量。
 *
 * 都是"进程内事实"：Host 重启即消失，重启后由快照的持久字段与默认值重建。
 * 持久化事实（phase、lastError、行）归 SessionRepository，两者不混。
 */

export interface PendingPermissionEntry {
  sessionId: string;
  interaction: PendingInteraction;
  resolve(decision: PermissionDecision): void;
}

export interface TurnTokenUsage {
  inputTokens: number | null;
  outputTokens: number | null;
}

export class SessionStateStore {
  private readonly pending = new Map<string, PendingPermissionEntry>();
  private readonly inboxChanges = new Emitter<ApprovalInboxSnapshot>();
  private readonly usage = new Map<string, SessionUsageState>();

  readonly onApprovalInbox: Event<ApprovalInboxSnapshot> = (listener) => {
    const subscription = this.inboxChanges.event(listener);
    listener(this.inboxSnapshot());
    return subscription;
  };

  private inboxSnapshot(added?: PendingApprovalRef): ApprovalInboxSnapshot {
    return {
      requests: Array.from(this.pending, ([interactionId, entry]) => ({
        sessionId: entry.sessionId,
        interactionId,
      })),
      ...(added ? { added } : {}),
    };
  }

  addPending(entry: PendingPermissionEntry): void {
    this.pending.set(entry.interaction.interactionId, entry);
    this.inboxChanges.fire(this.inboxSnapshot({
      sessionId: entry.sessionId,
      interactionId: entry.interaction.interactionId,
    }));
  }

  getPending(interactionId: string): PendingPermissionEntry | undefined {
    return this.pending.get(interactionId);
  }

  deletePending(interactionId: string): void {
    if (this.pending.delete(interactionId)) this.inboxChanges.fire(this.inboxSnapshot());
  }

  /** 按注册顺序返回（Map 保序），快照顺序因此稳定。 */
  pendingEntriesFor(sessionId: string): PendingPermissionEntry[] {
    const entries: PendingPermissionEntry[] = [];
    for (const entry of this.pending.values()) {
      if (entry.sessionId === sessionId) entries.push(entry);
    }
    return entries;
  }

  pendingInteractionsFor(sessionId: string): PendingInteraction[] {
    return this.pendingEntriesFor(sessionId).map((entry) => entry.interaction);
  }

  /**
   * 来源是某条子会话的挂起交互（反向查询）。
   *
   * 审批挂在父会话上（`entry.sessionId` 是父），因此按子会话删除/取消时要
   * 靠 `interaction.origin.childSessionId` 找回它们，否则父会话里会留下
   * 一条永远无法满足的审批条。
   */
  pendingEntriesWithOrigin(sessionId: string): PendingPermissionEntry[] {
    const entries: PendingPermissionEntry[] = [];
    for (const entry of this.pending.values()) {
      if (entry.interaction.origin?.childSessionId === sessionId) {
        entries.push(entry);
      }
    }
    return entries;
  }

  setContext(sessionId: string, contextWindow: SessionUsageState["contextWindow"]): SessionUsageState {
    const next = { ...this.usageFor(sessionId), contextWindow };
    this.usage.set(sessionId, next);
    return next;
  }

  sessionIdsWithUsage(): Iterable<string> { return this.usage.keys(); }

  usageFor(sessionId: string): SessionUsageState {
    return this.usage.get(sessionId) ?? emptySessionUsage();
  }

  /** 累计输入输出与上下文占用独立。每个模型步骤更新窗口，每轮收尾累计一次。 */
  recordUsage(sessionId: string, turnUsage: TurnTokenUsage): void {
    const current = this.usageFor(sessionId);
    this.usage.set(sessionId, {
      contextWindow: current.contextWindow,
      cumulative: {
        ...current.cumulative,
        inputTokens: current.cumulative.inputTokens + (turnUsage.inputTokens ?? 0),
        outputTokens: current.cumulative.outputTokens + (turnUsage.outputTokens ?? 0),
      },
    });
  }

  deleteSession(sessionId: string): void {
    this.usage.delete(sessionId);
    for (const [interactionId, entry] of [...this.pending]) {
      if (entry.sessionId === sessionId) this.deletePending(interactionId);
    }
  }

  clear(): void {
    this.pending.clear();
    this.inboxChanges.fire(this.inboxSnapshot());
    this.inboxChanges.dispose();
    this.usage.clear();
  }
}
