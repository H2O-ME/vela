import type { ApprovalActivation } from "@vela/shared";
import { t } from "../i18n/messages.js";
import { hasApproval } from "./approvalInbox.js";
import { beginNavigation } from "./sessionNavigation.js";
import { useWorkbench } from "./workbench.js";
import type { WorkbenchState } from "./workbenchTypes.js";

/** React 已挂载并聚焦该卡片后才确认点击。窗口在此之前重载，主进程会重送。 */
export function reportApprovalCardShown(selected: NonNullable<WorkbenchState["selectedApproval"]>): void {
  const state = useWorkbench.getState();
  if (selected === state.selectedApproval && selected !== state.displayedApproval &&
      selected.sessionId === state.activeSessionId && hasApproval(state.approvalInbox, selected) &&
      state.pendingInteractions.some(item => item.interactionId === selected.interactionId)) {
    useWorkbench.setState({ displayedApproval: selected });
  }
}

export function connectApprovalNotifications(): () => void {
  const bridge = window.vela?.approvalNotifications;
  if (!bridge || window.vela?.platform !== "win32") return () => {};
  let pending: ApprovalActivation | null = null;
  let lastHandledId: string | null = null;
  let visibleAtClick: WorkbenchState["displayedApproval"] = null;
  let attempted = false;
  let retried = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function wake(): void {
    const target = pending;
    const state = useWorkbench.getState();
    if (!target || !state.approvalInbox) return;
    const expired = !hasApproval(state.approvalInbox, target);
    const shown = state.displayedApproval;
    // 从侧栏手动重试也能完成同一次导航，但点击前可见的旧卡片不能代新点击确认。
    const displayed = shown && shown !== visibleAtClick && shown === state.selectedApproval &&
      shown.sessionId === target.sessionId && shown.interactionId === target.interactionId &&
      (!shown.activationId || shown.activationId === target.activationId);
    if (expired || displayed) {
      pending = null;
      lastHandledId = target.activationId;
      clearTimeout(timer);
      if (expired) state.setError(t("approval.ended"));
      bridge!.handled(target);
      return;
    }
    // 首次加载失败时保留原点击；成功重新加载目录会唤醒导航。
    if (state.directoryStatus === "error") {
      retryOnce(target);
      return;
    }
    if (state.directoryStatus !== "ready" || attempted) return;
    attempted = true;
    if (!retried && !state.sessions.some(session => session.id === target.sessionId)) {
      // 新项目的审批可能先于目录变更事件到达，先重新向 Host 获取项目和会话。
      retryOnce(target);
      return;
    }
    void state.selectApproval(target.sessionId, target.interactionId, target.activationId).then(outcome => {
      if (pending === target && outcome === "retry") retryOnce(target);
    });
  }
  function retryOnce(target: ApprovalActivation): void {
    if (retried) return;
    retried = true;
    // 暂时的加载或项目打开失败可自动重试一次；持续故障时保留手动重试与窗口重载入口。
    timer = setTimeout(() => {
      if (pending !== target) return;
      attempted = false;
      const state = useWorkbench.getState();
      if (state.directoryStatus === "loading") return;
      if (state.directoryStatus === "error" || !state.sessions.some(session => session.id === target.sessionId)) {
        void state.loadProjects().catch(() => {});
      } else {
        wake();
      }
    }, 1000);
  }
  const unsubscribe = useWorkbench.subscribe((next, previous) => {
    if (!pending) return;
    if (next.directoryStatus === "ready" && previous.directoryStatus !== "ready") attempted = false;
    if (!previous.sessions.some(s => s.id === pending?.sessionId) && next.sessions.some(s => s.id === pending?.sessionId)) attempted = false;
    wake();
  });
  const stop = bridge.onActivated((target) => {
    if (lastHandledId === target.activationId) {
      bridge.handled(target);
      return;
    }
    if (pending?.activationId === target.activationId) return;
    if (pending && attempted) beginNavigation();
    clearTimeout(timer);
    pending = target;
    visibleAtClick = useWorkbench.getState().displayedApproval;
    attempted = retried = false;
    wake();
  });
  return () => {
    pending = null;
    clearTimeout(timer);
    stop();
    unsubscribe();
  };
}
