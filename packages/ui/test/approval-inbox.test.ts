import assert from "node:assert/strict";
import { test } from "node:test";
import type { ServiceAccess } from "@vela/client";
import { PROTOCOL_VERSION, type ApprovalActivation, type ConversationFrame, type PendingInteraction, type Session } from "@vela/shared";
import { t } from "../src/i18n/messages.js";
import { approvalForCard } from "../src/store/approvalInbox.js";
import { connectApprovalNotifications, reportApprovalCardShown } from "../src/store/approvalNotifications.js";
import { emptySessionProjection } from "../src/store/projection.js";
import { setServiceAccess, useWorkbench } from "../src/store/workbench.js";

function card(interactionId: string): PendingInteraction {
  return {
    interactionId, kind: "permission", anchorRowId: null, createdAt: 0,
    payload: { kind: "permission", toolCallId: "call", toolName: "Write", summary: "write", detail: {}, options: [{ optionId: "deny" }] },
  };
}

const target: ApprovalActivation = { sessionId: "B", interactionId: "request-B", activationId: "native-click" };
const turn = () => new Promise<void>(resolve => setImmediate(resolve));

function installNotificationBridge(acknowledged: ApprovalActivation[]): void {
  Object.defineProperty(globalThis, "window", { configurable: true, value: { vela: { platform: "win32",
    approvalNotifications: {
      onActivated(fn: (event: ApprovalActivation) => void) { fn(target); return () => {}; },
      handled(event: ApprovalActivation) { acknowledged.push(event); },
    },
  } } });
}

function snapshot(items: PendingInteraction[]): ConversationFrame {
  const base = emptySessionProjection();
  return {
    subscriptionId: "B", fromSeq: 0, toSeq: 1,
    payload: { ...base, kind: "snapshot", protocolVersion: PROTOCOL_VERSION, sessionId: "B", seq: 1,
      rows: { window: [], firstRowId: null, totalCount: 0 }, pendingInteractions: items,
    },
  };
}

test("过期点击不打断当前操作，也不选中该会话的其他审批卡", async tctx => {
  const original = useWorkbench.getState();
  tctx.after(() => useWorkbench.setState(original, true));
  const first = card("first");
  const second = card("second");
  const requests = [first, second].map(({ interactionId }) => ({ sessionId: "A", interactionId }));
  useWorkbench.setState({ activeSessionId: "A", approvalInbox: { requests }, selectedApproval: requests[1]!, pendingInteractions: [first, second] });
  let dismisses = 0;
  const stop = useWorkbench.subscribe((next, previous) => {
    if (next.selectedApproval && next.selectedApproval !== previous.selectedApproval) dismisses++;
  });
  tctx.after(stop);
  assert.equal(await useWorkbench.getState().selectApproval("B", "ended"), "expired");
  const after = useWorkbench.getState();
  assert.equal(after.errorMessage, t("approval.ended"));
  assert.equal(after.activeSessionId, "A");
  assert.equal(approvalForCard(after), second);
  assert.equal(dismisses, 0);
  assert.equal(approvalForCard({ ...after, selectedApproval: { sessionId: "A", interactionId: "absent" } }), undefined);
});

test("目录失败、打开失败与首张快照迟到均保留点击，卡片挂载后才确认", async tctx => {
  const original = useWorkbench.getState();
  const acknowledged: ApprovalActivation[] = [];
  let deliverFrame!: (frame: ConversationFrame) => void;
  let directoryFails = true;
  let openFails = true;
  const sessions = ["A", "B"].map(id => ({ id, projectId: id })) as Session[];
  const services = {
    projectService: {
      async list() {
        if (directoryFails) throw Error("temporary directory failure");
        return [{ id: "A" }, { id: "B" }];
      },
      async open() { if (openFails) throw Error("temporary open failure"); },
    },
    sessionService: { async list() { return sessions; } },
    agentService: {
      onDynamicSessionEvent: () => (listener: typeof deliverFrame) => {
        deliverFrame = listener;
        return { dispose() {} };
      },
    },
  };
  setServiceAccess(services as unknown as ServiceAccess);
  useWorkbench.setState({ connected: true, directoryStatus: "loading", activeSessionId: "A", activeProjectId: "A",
    approvalInbox: { requests: [target] }, selectedApproval: null, displayedApproval: null });
  installNotificationBridge(acknowledged);
  let disconnect = connectApprovalNotifications();
  tctx.after(() => {
    disconnect();
    useWorkbench.getState().disposeSubscription();
    useWorkbench.setState(original, true);
    setServiceAccess(null);
    Reflect.deleteProperty(globalThis, "window");
  });

  await assert.rejects(useWorkbench.getState().loadProjects(), /directory failure/);
  assert.equal(useWorkbench.getState().directoryStatus, "error");
  assert.deepEqual(acknowledged, []);
  directoryFails = false;
  await useWorkbench.getState().loadProjects();
  deliverFrame(snapshot([card("sibling")]));
  await turn();
  assert.equal(useWorkbench.getState().activeSessionId, "A");
  assert.equal(useWorkbench.getState().selectedApproval, null);
  deliverFrame(snapshot([card("sibling"), card(target.interactionId)]));
  await turn();
  assert.equal(useWorkbench.getState().errorMessage, "temporary open failure");
  assert.deepEqual(acknowledged, []);
  assert.equal(useWorkbench.getState().activeSessionId, "A");
  openFails = false;
  await useWorkbench.getState().loadProjects();
  await turn();
  const selected = useWorkbench.getState().selectedApproval!;
  assert.equal(approvalForCard(useWorkbench.getState())?.interactionId, target.interactionId);
  assert.deepEqual(acknowledged, []);
  disconnect();
  disconnect = connectApprovalNotifications();
  await turn();
  reportApprovalCardShown(selected);
  assert.deepEqual(acknowledged, []);
  reportApprovalCardShown(useWorkbench.getState().selectedApproval!);
  assert.deepEqual(acknowledged, [target]);
});

for (const result of ["发现新项目", "仍缺目标项目", "目录读取失败"] as const) {
  test(`就绪目录缺目标时自动刷新一次：${result}`, async tctx => {
    tctx.mock.timers.enable({ apis: ["setTimeout"] });
    const original = useWorkbench.getState();
    const acknowledged: ApprovalActivation[] = [];
    const sessions = ["A", "B"].map(id => ({ id, projectId: id })) as Session[];
    let directoryReads = 0;
    let recovered = false;
    setServiceAccess({
      projectService: {
        async list() {
          directoryReads++;
          if (!recovered && result === "目录读取失败") throw Error("unavailable");
          return !recovered && result === "仍缺目标项目" ? [{ id: "A" }] : [{ id: "A" }, { id: "B" }];
        },
        async open({ projectId }: { projectId: string }) { assert.equal(projectId, "B"); },
      },
      sessionService: { async list() { return sessions; } },
      agentService: {
        onDynamicSessionEvent: () => (listener: (frame: ConversationFrame) => void) => {
          listener(snapshot([card("sibling"), card(target.interactionId)]));
          return { dispose() {} };
        },
      },
    } as unknown as ServiceAccess);
    useWorkbench.setState({ connected: true, directoryStatus: "ready", sessions: sessions.slice(0, 1),
      activeProjectId: "A", activeSessionId: "A", approvalInbox: { requests: [target] } });
    installNotificationBridge(acknowledged);
    const disconnect = connectApprovalNotifications();
    tctx.after(() => {
      disconnect();
      useWorkbench.getState().disposeSubscription();
      useWorkbench.setState(original, true);
      setServiceAccess(null);
      Reflect.deleteProperty(globalThis, "window");
    });

    tctx.mock.timers.tick(1000);
    await turn();
    assert.equal(directoryReads, 1);
    if (result !== "发现新项目") {
      assert.equal(useWorkbench.getState().activeSessionId, "A");
      assert.equal(useWorkbench.getState().selectedApproval, null);
      assert.deepEqual(acknowledged, []);
      useWorkbench.getState().setError(null);
      tctx.mock.timers.tick(5000);
      await turn();
      assert.equal(directoryReads, 1);
      recovered = true;
      await useWorkbench.getState().loadProjects();
      await turn();
    }
    assert.equal(approvalForCard(useWorkbench.getState())?.interactionId, target.interactionId);
    assert.deepEqual(acknowledged, []);
    reportApprovalCardShown(useWorkbench.getState().selectedApproval!);
    assert.deepEqual(acknowledged, [target]);
  });
}
