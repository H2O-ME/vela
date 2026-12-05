import assert from "node:assert/strict";
import { test } from "node:test";
import type { ApprovalInboxSnapshot } from "@vela/shared";
import type { PermissionRequest } from "@vela/agent-core";
import { SessionPermissionCoordinator } from "../src/session-permission-coordinator.js";
import { SessionStateStore } from "../src/session-state.js";

test("父子任务各自收尾，其他来源的请求在原会话仍可审批", async () => {
  const state = new SessionStateStore();
  const requests = new SessionPermissionCoordinator({
    state,
    frames: { broadcastState() {} },
    activeTurn: () => undefined,
    applySessionRules() {},
  });
  const inbox: ApprovalInboxSnapshot[] = [];
  const sub = state.onApprovalInbox((snapshot) => inbox.push(snapshot));
  const base: PermissionRequest = {
    sessionId: "parent",
    requestId: "own",
    toolCallId: "call",
    toolName: "Write",
    needsApproval: true,
    sideEffect: "write",
    reason: "write",
    input: { file_path: "private.txt" },
  };
  const controller = new AbortController();
  const own = requests.request(base, controller.signal);
  const delegate = (childSessionId: string, requestId: string) => requests.request(
    {
      ...base,
      requestId,
      origin: {
        kind: "subagent",
        agentId: "agent",
        agentType: "general",
        childSessionId,
        parentSessionId: "parent",
      },
    },
    controller.signal,
  );
  const child = delegate("child", "delegated");
  const other = requests.request(
    { ...base, sessionId: "other", requestId: "third" },
    controller.signal,
  );
  assert.deepEqual(inbox.at(-1)?.requests, [
    { sessionId: "parent", interactionId: "own" },
    { sessionId: "parent", interactionId: "delegated" },
    { sessionId: "other", interactionId: "third" },
  ]);
  const stillPending = inbox.at(-1)!.requests;
  const siblingRequests = [delegate("sibling", "sibling-1"), delegate("sibling", "sibling-2")];
  assert.equal(state.pendingInteractionsFor("parent").length, 4);
  requests.resolveTurn("sibling");
  assert.deepEqual(inbox.at(-1), { requests: stillPending });
  assert.deepEqual(state.pendingInteractionsFor("parent").map(entry => entry.interactionId), ["own", "delegated"]);
  assert.deepEqual(await Promise.all(siblingRequests), ["deny", "deny"]);
  const offered = state.getPending("own")!.interaction.payload.options.find((option) => option.optionId === "allowSession");
  assert.ok(offered?.permissionUpdates?.length);
  assert.throws(
    () => requests.respond("parent", "own", "allow", offered.permissionUpdates, "allow"),
    /permission.invalid-option/,
  );
  requests.resolveTurn("parent");
  assert.equal(await own, "deny");
  assert.deepEqual(inbox.at(-1), {
    requests: [
      { sessionId: "parent", interactionId: "delegated" },
      { sessionId: "other", interactionId: "third" },
    ],
  });
  assert.throws(
    () => requests.respond("other", "delegated", "allow", []),
    /permission.not-found/,
  );
  requests.respond("parent", "delegated", "allow", []);
  assert.equal(await child, "allow");
  controller.abort();
  assert.equal(await other, "deny");
  assert.deepEqual(inbox.at(-1), { requests: [] });
  sub.dispose();
});
