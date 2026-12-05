import assert from "node:assert/strict";
import { test } from "node:test";
import type { PendingInteraction } from "@vela/shared";
import { approvalForCard } from "../src/store/approvalInbox.js";
import { t } from "../src/i18n/messages.js";
import { useWorkbench } from "../src/store/workbench.js";
import { connectApprovalNotifications } from "../src/store/approvalNotifications.js";

test("a notification targets its exact card, even when session frames lag behind the inbox", async () => {
  const card = (interactionId: string): PendingInteraction => ({
    interactionId,
    kind: "permission",
    anchorRowId: null,
    createdAt: 0,
    payload: {
      kind: "permission",
      toolCallId: "call",
      toolName: "Write",
      summary: "write",
      detail: {},
      options: [{ optionId: "deny" }],
    },
  });
  const first = card("first");
  const second = card("second");
  const requests = [first, second].map(({ interactionId }) => ({
    sessionId: "task",
    interactionId,
  }));
  const selectedApproval = { sessionId: "task", interactionId: "second" };
  const state = {
    activeSessionId: "task",
    selectedApproval,
    approvalInbox: { requests },
  };
  assert.equal(
    approvalForCard({ ...state, pendingInteractions: [first] }),
    undefined,
  );
  assert.equal(
    approvalForCard({ ...state, pendingInteractions: [first, second] }),
    second,
  );

  // Clicking an old toast must not navigate to the remaining sibling request.
  useWorkbench.setState({
    activeSessionId: "another-task",
    approvalInbox: { requests: requests.slice(0, 1) },
  });
  await useWorkbench.getState().selectApproval("task", "second");
  assert.equal(useWorkbench.getState().activeSessionId, "another-task");
  assert.equal(useWorkbench.getState().errorMessage, t("approval.ended"));
});

test("a toast clicked before startup is acknowledged only by a renderer that finishes navigation", async (t) => {
  const target = { sessionId: "task", interactionId: "requested" };
  let nativePending = true;
  let opened = 0;
  let release!: () => void;
  const navigation = new Promise<void>((resolve) => { release = resolve; });
  const original = useWorkbench.getState();
  useWorkbench.setState({ approvalInbox: null, sessionsLoaded: false, selectApproval: async () => {
    opened += 1;
    await navigation;
  } });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { vela: { platform: "win32", approvalNotifications: {
      onActivated(listener: (value: typeof target) => void) {
        if (nativePending) listener(target);
        return () => {};
      },
      handled() { nativePending = false; },
    } } },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window");
    useWorkbench.setState(original, true);
  });
  const disconnect = connectApprovalNotifications();
  useWorkbench.setState({ approvalInbox: { requests: [target] } });
  assert.equal(opened, 0);
  useWorkbench.setState({ sessionsLoaded: true });
  assert.equal(opened, 1);
  disconnect();
  release();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(nativePending, true);
  t.after(connectApprovalNotifications());
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(opened, 2);
  assert.equal(nativePending, false);
});
