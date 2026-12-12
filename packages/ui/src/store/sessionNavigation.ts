import type { ServiceAccess } from "@vela/client";
import { t } from "../i18n/messages.js";
import { describeError } from "../lib/errors.js";
import { hasApproval } from "./approvalInbox.js";
import { emptySessionProjection } from "./projection.js";
import { acquireSession, releaseSession, waitForApprovalCard } from "./sessionDataLayer.js";
import type { WorkbenchActions, WorkbenchState } from "./workbenchTypes.js";

let current: AbortController | undefined;

/** 后来的导航取代旧意图，旧项目的慢响应不能再切换工作台。 */
export function beginNavigation(): AbortSignal {
  current?.abort();
  current = new AbortController();
  return current.signal;
}

export async function selectSessionAction(
  requireServices: () => ServiceAccess,
  get: () => WorkbenchState & WorkbenchActions,
  set: (patch: Partial<WorkbenchState>) => void,
  sessionId: string,
  approval?: NonNullable<WorkbenchState["selectedApproval"]>,
): ReturnType<WorkbenchActions["selectApproval"]> {
  const signal = beginNavigation();
  function checkApproval(): "expired" | "retry" | undefined {
    if (!approval) return;
    const state = get();
    if (!state.approvalInbox) return "retry";
    if (!hasApproval(state.approvalInbox, approval)) {
      set({ errorMessage: t("approval.ended"), ...(state.selectedApproval && !hasApproval(state.approvalInbox, state.selectedApproval) ? { selectedApproval: null } : {}) });
      return "expired";
    }
    if (state.directoryStatus !== "ready" || !state.sessions.some((session) => session.id === sessionId)) {
      set({ errorMessage: t("approval.sessionUnavailable") });
      return "retry";
    }
  }
  const unavailable = checkApproval();
  if (unavailable) return unavailable;
  try {
    const services = requireServices();
    const target = get().sessions.find((session) => session.id === sessionId);
    if (approval) {
      const ready = await waitForApprovalCard(services, sessionId, approval.interactionId, signal);
      if (signal.aborted) return "superseded";
      const changed = checkApproval();
      if (changed) return changed;
      if (!ready) {
        set({ errorMessage: t("approval.notifications.navigationError") });
        return "retry";
      }
    }
    if (target && target.projectId !== get().activeProjectId) {
      await services.projectService.open({ projectId: target.projectId });
    }
    if (signal.aborted) return "superseded";
    const changed = checkApproval();
    if (changed) return changed;
    const entry = acquireSession(services, sessionId);
    if (approval && (entry.status !== "ready" || !entry.hasSnapshot ||
        !entry.projection.pendingInteractions.some((item) => item.interactionId === approval.interactionId))) {
      if (get().activeSessionId !== sessionId) releaseSession(sessionId);
      return "retry";
    }
    const previous = get().activeSessionId;
    if (previous && previous !== sessionId) releaseSession(previous);
    // 会话、准确的卡片和投影同时公布；只有这一刻才能收起设置/输入对话框。
    // 同时记住目标桶的 activeTaskId（ZCode workspace 分桶）：切项目回来一步到位。
    // 未读清除与投影同帧（审计 C5：分两个 set 会留一帧未读残留）。
    set({
      ...(target ? { activeProjectId: target.projectId } : {}),
      activeSessionId: sessionId, selectedApproval: approval ?? null,
      ...(target?.unreadAt != null
        ? {
            sessions: get().sessions.map((session) =>
              session.id === sessionId ? { ...session, unreadAt: null } : session,
            ),
          }
        : {}),
      ...(target
        ? {
            activeSessionByProject: {
              ...get().activeSessionByProject,
              [target.projectId]: sessionId,
            },
          }
        : {}),
      ...(entry.hasSnapshot ? entry.projection : emptySessionProjection()),
      sessionLoading: entry.status === "connecting" && !entry.hasSnapshot,
      sessionLoadError: entry.error ? describeError(entry.error) : null,
    });
    if (target?.unreadAt != null) {
      void services.sessionService.patch({ sessionId, unread: false }).catch(() => undefined);
    }
    return "selected";
  } catch (error) {
    if (signal.aborted) return "superseded";
    set({ errorMessage: describeError(error) });
    return "retry";
  }
}
