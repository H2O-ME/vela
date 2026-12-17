import type { ServiceAccess } from "@vela/client";
import { t } from "../i18n/messages.js";
import { describeError } from "../lib/errors.js";
import { hasApproval } from "./approvalInbox.js";
import { emptySessionProjection } from "./projection.js";
import { acquireSession, releaseSession, waitForApprovalCard } from "./sessionDataLayer.js";
import type { WorkbenchActions, WorkbenchState } from "./workbenchTypes.js";

/** 已落位会话写回 Host 选择记录；失败不打断本次导航（与首选模型同纪律）。 */
async function rememberSelection(
  services: ServiceAccess,
  projectId: string,
  sessionId: string | null,
): Promise<void> {
  try {
    await services.projectService.rememberLastSelection({ projectId, sessionId });
  } catch {
    // 落盘失败只影响下次启动恢复，不打断当前选择。
  }
}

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
  signal: AbortSignal = beginNavigation(),
): ReturnType<WorkbenchActions["selectApproval"]> {
  // 显式选择才走这里：用户点击任务/命令中心定位/有效审批跳转都在此落位。
  // 目录刷新、启动恢复的草稿落位、归档回收都不经过本函数，不会在此改写
  // 选择记录；只有会话与投影同时公布的那一刻才记一条（与审批卡同帧纪律）。
  if (signal.aborted) return "superseded";
  // 导航意图成立立刻广播回对话：插件市场主视图在上方盖住时，用户已感知
  // 「点了任务没反应」；等投影落位再关，市场页会多盖住数百毫秒。
  // 审批卡过期（expired）不离开当前视图——与 useDismissOnApprovalNavigation
  // 「过期点击保留输入框」的纪律一致；下面的 checkApproval 判定 expired 时撤回信号。
  const chatFocusVersion = get().chatFocusRequestVersion + 1;
  set({ chatFocusRequestVersion: chatFocusVersion });
  function checkApproval(): "expired" | "retry" | undefined {
    if (!approval) return;
    const state = get();
    if (!state.approvalInbox) return "retry";
    if (!hasApproval(state.approvalInbox, approval)) {
      set({ errorMessage: t("approval.ended"), chatFocusRequestVersion: chatFocusVersion - 1, ...(state.selectedApproval && !hasApproval(state.approvalInbox, state.selectedApproval) ? { selectedApproval: null } : {}) });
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
    // 同时记住目标桶的 activeTaskId（ZCode workspace 分桶）：仅供本窗口内
    // 草稿/会话互切的即时状态，不再作为跨工作区导航的自动恢复依据。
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
    // 落位与选择记录同帧之后再记 Host：用户在此期间已切走则信号失效，
    // 迟到记录不能覆盖后一次选择。
    if (!signal.aborted && target) {
      void rememberSelection(services, target.projectId, sessionId);
    }
    return "selected";
  } catch (error) {
    if (signal.aborted) return "superseded";
    set({ errorMessage: describeError(error) });
    return "retry";
  }
}
