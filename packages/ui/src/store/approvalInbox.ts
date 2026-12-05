import type { ApprovalInboxSnapshot, PendingApprovalRef } from "@vela/shared";
import { t } from "../i18n/messages.js";
import type { WorkbenchActions, WorkbenchState } from "./workbenchTypes.js";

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

export async function selectApprovalAction(
  get: () => WorkbenchState & WorkbenchActions,
  set: (patch: Partial<WorkbenchState>) => void,
  sessionId: string,
  interactionId: string,
): Promise<void> {
  const target = { sessionId, interactionId };
  const state = get();
  set({ selectedApproval: target });
  if (!hasApproval(state.approvalInbox, target)) {
    set({ errorMessage: t("approval.ended") });
    return;
  }
  if (!state.sessions.some((session) => session.id === sessionId)) {
    set({ errorMessage: t("approval.sessionUnavailable") });
    return;
  }
  await state.selectSession(sessionId);
  if (get().selectedApproval !== target) return;
  if (!hasApproval(get().approvalInbox, target)) {
    set({ selectedApproval: null, errorMessage: t("approval.ended") });
  }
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
  if (
    target &&
    target.sessionId === state.activeSessionId &&
    hasApproval(state.approvalInbox, target)
  ) {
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
