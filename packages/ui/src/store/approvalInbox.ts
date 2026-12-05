import type { ApprovalInboxSnapshot, PendingApprovalRef } from "@vela/shared";
import type { WorkbenchState } from "./workbenchTypes.js";

export function hasApproval(
  snapshot: ApprovalInboxSnapshot | null,
  ref: PendingApprovalRef,
): boolean {
  return (
    snapshot?.requests.some(
      (request) =>
        request.sessionId === ref.sessionId &&
        request.interactionId === ref.interactionId,
    ) ?? false
  );
}

export function approvalForCard(
  state: Pick<
    WorkbenchState,
    | "selectedApproval"
    | "activeSessionId"
    | "approvalInbox"
    | "pendingInteractions"
  >,
) {
  const target = state.selectedApproval;
  if (target) {
    // 用户明确点选了一条审批。目标消失时，回落到另一张卡可能让人批准错误的操作。
    if (target.sessionId !== state.activeSessionId || !hasApproval(state.approvalInbox, target)) return undefined;
    return state.pendingInteractions.find(
      (item) => item.interactionId === target.interactionId,
    );
  }
  return state.pendingInteractions.find(
    (item) =>
      !state.approvalInbox ||
      state.approvalInbox.requests.some(
        (request) =>
          request.sessionId === state.activeSessionId &&
          request.interactionId === item.interactionId,
      ),
  );
}
