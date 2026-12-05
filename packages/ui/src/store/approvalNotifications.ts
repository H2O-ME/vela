import type { PendingApprovalRef } from "@vela/shared";
import { t } from "../i18n/messages.js";
import { useWorkbench } from "./workbench.js";

/** A notification click may arrive before the reloaded window has its snapshot. */
export function connectApprovalNotifications(): () => void {
  const bridge = window.vela?.approvalNotifications;
  if (!bridge || window.vela?.platform !== "win32") return () => {};
  let active = true;
  let pending: PendingApprovalRef | null = null;
  let navigating: PendingApprovalRef | null = null;
  const deliver = () => {
    const state = useWorkbench.getState();
    if (!pending || !state.approvalInbox || !state.sessionsLoaded) return;
    const target = pending;
    pending = null;
    if (navigating?.sessionId === target.sessionId && navigating.interactionId === target.interactionId) return;
    navigating = target;
    void state.selectApproval(target.sessionId, target.interactionId).then(() => {
      if (active && navigating === target) bridge.handled(target);
    }).catch(() => {
      if (active && navigating === target) state.setError(t("approval.notifications.navigationError"));
    }).finally(() => {
      if (navigating === target) navigating = null;
    });
  };
  const unsubscribe = useWorkbench.subscribe(deliver);
  const stop = bridge.onActivated((target) => {
    pending = target;
    deliver();
  });
  return () => { active = false; stop(); unsubscribe(); };
}
