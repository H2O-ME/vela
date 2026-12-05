import assert from "node:assert/strict";
import { test } from "node:test";
import type { ApprovalInboxSnapshot } from "@vela/shared";
import type { PermissionRequest } from "@vela/agent-core";
import { SessionPermissionCoordinator } from "../src/session-permission-coordinator.js";
import { SessionStateStore } from "../src/session-state.js";

test("a completed parent leaves its child's approval actionable alongside another task", async () => {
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
  const child = requests.request(
    {
      ...base,
      requestId: "delegated",
      origin: {
        kind: "subagent",
        agentId: "agent",
        agentType: "general",
        childSessionId: "child",
        parentSessionId: "parent",
      },
    },
    controller.signal,
  );
  const other = requests.request(
    { ...base, sessionId: "other", requestId: "third" },
    controller.signal,
  );
  assert.deepEqual(inbox.at(-1)?.requests, [
    { sessionId: "parent", interactionId: "own" },
    { sessionId: "parent", interactionId: "delegated" },
    { sessionId: "other", interactionId: "third" },
  ]);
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
