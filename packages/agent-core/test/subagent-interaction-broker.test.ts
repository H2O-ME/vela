import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createSubagentInteractionBroker,
  type PermissionBroker,
  type PermissionRequest,
} from "../src/permission.js";

/**
 * 子代理交互 broker 的包装语义。
 *
 * 照 ZCode `core/tests/subagent-interaction-broker.test.ts` 的两条不变量：
 * - `sessionId` 由外层无条件改写成 `parentSessionId`（任意深度都落到根会话）；
 * - `origin` 保留内层已有值（归属永远是真正发起请求的那个子代理）。
 */

const childRequest: PermissionRequest = {
  requestId: "turn-child:call",
  sessionId: "ses_child",
  turnId: "turn-child",
  toolCallId: "call",
  toolName: "Bash",
  sideEffect: "execute",
  needsApproval: true,
  input: { command: "ls" },
  reason: "run",
};

/** 记录收到的请求并原样返回 allow，用于断言改写结果。 */
function capturingBroker(): PermissionBroker & {
  seen: PermissionRequest[];
} {
  const state = {
    seen: [] as PermissionRequest[],
    async request(request: PermissionRequest) {
      state.seen.push(request);
      return "allow" as const;
    },
  };
  return state;
}

test("child 请求被改写为父会话并标注 origin", async () => {
  const parent = capturingBroker();
  const broker = createSubagentInteractionBroker(parent, {
    agentId: "agent_1",
    agentType: "general-purpose",
    childSessionId: "ses_child",
    description: "查一下文件",
    parentSessionId: "ses_parent",
    parentToolCallId: "call_parent",
    parentTurnId: "turn_parent",
  });

  assert.equal(
    await broker.request(childRequest, new AbortController().signal),
    "allow",
  );

  const seen = parent.seen[0];
  assert.ok(seen);
  assert.equal(seen.sessionId, "ses_parent");
  assert.deepEqual(seen.origin, {
    kind: "subagent",
    agentId: "agent_1",
    agentType: "general-purpose",
    childSessionId: "ses_child",
    // childTurnId 取 child 请求自带的 turnId（ZCode 同一来源）。
    childTurnId: "turn-child",
    description: "查一下文件",
    parentSessionId: "ses_parent",
    parentToolCallId: "call_parent",
    parentTurnId: "turn_parent",
  });
  // 工具与入参原样透传：包装器只改路由身份。
  assert.equal(seen.toolName, "Bash");
  assert.equal(seen.toolCallId, "call");
});

test("已带 origin 的请求保留最内层归属，但 sessionId 仍被外层改写", async () => {
  const root = capturingBroker();
  // 包装链的执行顺序与 ZCode 一致：**离发起方最近的先执行**（它设定 origin、
  // 把 sessionId 改写成自己的父会话），离客户端最近的最后执行（它再改写
  // sessionId，但保留已有 origin）。因此 grandchild 的 wrapper 包着
  // child 的 wrapper，最外层才是根 broker。
  const childWrapper = createSubagentInteractionBroker(root, {
    agentId: "agent_child",
    agentType: "general-purpose",
    childSessionId: "ses_child",
    description: "中间层",
    parentSessionId: "ses_parent",
  });
  const grandchildWrapper = createSubagentInteractionBroker(childWrapper, {
    agentId: "agent_grandchild",
    agentType: "explore",
    childSessionId: "ses_grandchild",
    description: "内层",
    parentSessionId: "ses_child",
  });

  await grandchildWrapper.request(
    { ...childRequest, sessionId: "ses_grandchild" },
    new AbortController().signal,
  );

  const seen = root.seen[0];
  assert.ok(seen);
  // sessionId：两层都改写，最后一次（离客户端最近）胜出 → 根会话。
  assert.equal(seen.sessionId, "ses_parent");
  // origin：归属是真正发起请求的那个子代理，不被中间层覆盖。
  assert.deepEqual(seen.origin, {
    kind: "subagent",
    agentId: "agent_grandchild",
    agentType: "explore",
    childSessionId: "ses_grandchild",
    childTurnId: "turn-child",
    description: "内层",
    parentSessionId: "ses_child",
  });
});

test("没有 childTurnId 时 origin 不带该字段", async () => {
  const parent = capturingBroker();
  const broker = createSubagentInteractionBroker(parent, {
    agentId: "agent_1",
    agentType: "general-purpose",
    childSessionId: "ses_child",
    parentSessionId: "ses_parent",
  });

  await broker.request(
    { ...childRequest, turnId: undefined },
    new AbortController().signal,
  );

  const origin = parent.seen[0]?.origin;
  assert.ok(origin);
  assert.equal("childTurnId" in origin, false);
  assert.equal("description" in origin, false);
  assert.equal("parentToolCallId" in origin, false);
});
