import type { ComponentProps } from "react";
import { hasOlderRows } from "../store/projection.js";
import { useVelaStore } from "../store/StoreProvider.js";
import { ConversationTimeline } from "./ConversationTimeline.js";

/** 流式帧只更新时间线。工作台和作为 slot 传进来的输入区不订阅 rows。 */
export function ActiveConversationTimeline(props: Pick<ComponentProps<typeof ConversationTimeline>,
  "workspacePath" | "centeredEmptyLayout" | "onOpenFilePreview" | "onOpenChildSession" | "emptyState" | "bottomDock"
>) {
  const rows = useVelaStore((state) => state.rows);
  const sessionId = useVelaStore((state) => state.activeSessionId);
  const firstRowId = useVelaStore((state) => state.firstRowId);
  const loadingOlder = useVelaStore((state) => state.loadingOlder);
  const loadOlder = useVelaStore((state) => state.loadOlder);
  const running = useVelaStore((state) => state.control.phase === "running");
  const waitingForPermission = useVelaStore((state) => state.pendingInteractions.length > 0);
  const sessionLoading = useVelaStore((state) => state.sessionLoading);
  const promotingDraft = useVelaStore((state) => !!state.activeProjectId && state.submittingDraftScope === `draft:${state.activeProjectId}`);
  return (
    <ConversationTimeline {...props} rows={rows} sessionId={sessionId} running={running}
      waitingForPermission={waitingForPermission} sessionLoading={sessionLoading} promotingDraft={promotingDraft}
      hasOlder={hasOlderRows(rows, firstRowId)} loadingOlder={loadingOlder} onLoadOlder={loadOlder} />
  );
}
