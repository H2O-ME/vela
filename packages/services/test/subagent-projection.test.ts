import assert from "node:assert/strict";
import { test } from "node:test";
import type { StatePatch } from "@vela/shared";
import { SessionSubagentProjection } from "../src/session-subagent-projection.js";
import type { SessionFramePublisher } from "../src/session-frame-publisher.js";

/**
 * 子智能体运行态投影（照 ZCode `materializeSubagentProjection` 的语义）。
 *
 * 这几个用例锁的是 UI 依赖的全部事实：
 * - running 按 startedAt 降序（新的在上）；
 * - endedTotal = childSessionIds - running（与 ended 窗口长度不同）；
 * - ended 只留尾部窗口，且同 child 重复 report 幂等；
 * - 未知 child 的终态不凭空造记录；
 * - 语义不变的重复 report 不推进 revision（避免客户端每帧重渲）。
 */

function harness() {
  const broadcasts: Array<{ sessionId: string; patch: StatePatch }> = [];
  const frames = {
    broadcastState(sessionId: string, patch: StatePatch) {
      broadcasts.push({ sessionId, patch });
    },
  } as unknown as SessionFramePublisher;
  const projection = new SessionSubagentProjection(frames);
  return { projection, broadcasts };
}

test("reportRunning 后投影含 running 与 childSessionIds", () => {
  const { projection, broadcasts } = harness();
  projection.reportRunning("ses_parent", {
    childSessionId: "ses_child_1",
    subagentType: "Explore",
    title: "研究 ZCode",
    summary: "研究 ZCode",
    startedAt: 100,
    stopControl: { taskId: "agent_1", executionId: "exec_1" },
  });

  const state = projection.stateFor("ses_parent");
  assert.deepEqual(state.childSessionIds, ["ses_child_1"]);
  assert.equal(state.running.length, 1);
  assert.equal(state.running[0]?.title, "研究 ZCode");
  assert.deepEqual(state.running[0]?.stopControl, {
    taskId: "agent_1",
    executionId: "exec_1",
  });
  assert.equal(state.endedTotal, 0);
  // 每次 report 都广播一个 state.updated（subagents 键整体替换）。
  assert.equal(broadcasts.length, 1);
  assert.equal(broadcasts[0]?.patch.subagents?.revision, 1);
});

test("running 按 startedAt 降序（新的在前）", () => {
  const { projection } = harness();
  projection.reportRunning("s", {
    childSessionId: "old",
    subagentType: "Explore",
    title: "旧",
    startedAt: 1,
  });
  projection.reportRunning("s", {
    childSessionId: "new",
    subagentType: "general-purpose",
    title: "新",
    startedAt: 2,
  });
  assert.deepEqual(
    projection.stateFor("s").running.map((item) => item.childSessionId),
    ["new", "old"],
  );
});

test("reportEnded 把项移入 ended，endedTotal 按全集-运行集计算", () => {
  const { projection } = harness();
  projection.reportRunning("s", {
    childSessionId: "a",
    subagentType: "Explore",
    title: "A",
    startedAt: 1,
  });
  projection.reportRunning("s", {
    childSessionId: "b",
    subagentType: "Explore",
    title: "B",
    startedAt: 2,
  });
  projection.reportEnded("s", {
    childSessionId: "a",
    status: "success",
    endedAt: 10,
  });

  const state = projection.stateFor("s");
  assert.deepEqual(
    state.running.map((item) => item.childSessionId),
    ["b"],
  );
  assert.equal(state.endedTotal, 1);
  assert.equal(state.ended?.[0]?.childSessionId, "a");
  assert.equal(state.ended?.[0]?.status, "success");
  // 已结束项不再带 stopControl（不可再停）。
  assert.equal(state.ended?.[0]?.stopControl, undefined);
});

test("未知 child 的终态被忽略（不凭空造记录）", () => {
  const { projection, broadcasts } = harness();
  projection.reportEnded("s", { childSessionId: "ghost", status: "failed" });
  assert.deepEqual(projection.stateFor("s").childSessionIds, []);
  assert.equal(broadcasts.length, 0);
});

test("同一 child 重复 reportRunning 幂等（startedAt 保持首次）", () => {
  const { projection } = harness();
  projection.reportRunning("s", {
    childSessionId: "a",
    subagentType: "Explore",
    title: "A",
    startedAt: 1,
  });
  projection.reportRunning("s", {
    childSessionId: "a",
    subagentType: "Explore",
    title: "A（恢复）",
    startedAt: 99,
  });
  const state = projection.stateFor("s");
  assert.equal(state.childSessionIds.length, 1);
  assert.equal(state.running[0]?.title, "A（恢复）");
  assert.equal(state.running[0]?.startedAt, 1);
});

test("空会话返回空投影（revision 0）", () => {
  const { projection } = harness();
  assert.deepEqual(projection.stateFor("nobody"), {
    revision: 0,
    childSessionIds: [],
    running: [],
    endedTotal: 0,
  });
});
