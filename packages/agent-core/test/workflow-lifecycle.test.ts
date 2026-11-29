import assert from "node:assert/strict";
import { test } from "node:test";
import {
  deriveWorkflowSchedulerState,
  WorkflowRunSnapshotSchema,
  type WorkflowGraphNode,
  type WorkflowRunSnapshot,
} from "@vela/shared";
import {
  applyWorkflowGraphSeed,
  applyWorkflowNodePromptUpdates,
  cancelWorkflowSnapshot,
  reconcileWorkflowSnapshotForResume,
  reopenWorkflowGraphNode,
} from "../src/workflow/lifecycle.js";
import {
  areExecutableNodesComplete,
  orderedReadyExecutableNodes,
  readyExecutableNodes,
} from "../src/workflow/scheduler/graph.js";

/**
 * Workflow 生命周期纯函数（照 ZCode lifecycle.ts / scheduler/graph.ts 的语义）：
 * 状态机迁移、图种子校验（环/自环/重复）、就绪派生。
 */

const STRATEGY = {
  clarify: { confidenceThreshold: 0.8, maxRounds: 3, minRounds: 1 },
  executor: {
    drainingChangeHours: 1,
    frontierTarget: 3,
    maxConcurrentLoops: 2,
    maxConsecutiveErrors: 3,
    maxPlannerRuns: 10,
  },
  finalCritic: { maxIterations: 3 },
  reactLoop: { maxRounds: 30 },
} as const;

const T = "2026-01-01T00:00:00.000Z";

function node(
  id: string,
  status: WorkflowGraphNode["status"],
  extra: Partial<WorkflowGraphNode> = {},
): WorkflowGraphNode {
  return { id, title: id, status, ...extra };
}

function snapshot(
  nodes: WorkflowGraphNode[],
  edges: Array<{ from: string; to: string }> = [],
  overrides: Partial<WorkflowRunSnapshot> = {},
): WorkflowRunSnapshot {
  return WorkflowRunSnapshotSchema.parse({
    runId: "run_1",
    kind: "expert",
    task: "do the thing",
    cwd: "/tmp/ws",
    status: "running",
    createdAt: T,
    updatedAt: T,
    schemaVersion: 1,
    strategy: STRATEGY,
    phaseOrder: ["exec"],
    phases: [{ phase: "exec", status: "active" }],
    graph: { nodes, edges },
    artifacts: [],
    ...overrides,
  });
}

test("resume 修复：陈旧 active 节点回落 pending，phase 与 activity 一并修复", () => {
  const snap = snapshot([
    node("a", "active", { phase: "exec" }),
    node("b", "completed", { phase: "exec" }),
  ]);
  const result = reconcileWorkflowSnapshotForResume(snap, { timestamp: T });

  assert.equal(result.changed, true);
  assert.deepEqual(result.nodeChanges, [
    { nodeId: "a", phase: "exec", status: "pending" },
  ]);
  const a = result.snapshot.graph.nodes.find((entry) => entry.id === "a");
  assert.equal(a?.status, "pending");
  assert.match(a?.error ?? "", /resume/i);
  // phase exec 里有被重置的节点 → phase 一并回到 pending。
  assert.deepEqual(result.phaseIds, ["exec"]);
  assert.equal(result.snapshot.phases[0]?.status, "pending");
  assert.equal(result.snapshot.updatedAt, T);
});

test("resume 幂等：没有 active 节点 / phase / activity 时原样返回", () => {
  // phase 也是 active 才会被修复，终态 fixture 必须整体一致。
  const snap = snapshot([node("a", "completed"), node("b", "pending")], [], {
    phases: [{ phase: "exec", status: "completed" }],
  });
  const result = reconcileWorkflowSnapshotForResume(snap, { timestamp: T });
  assert.equal(result.changed, false);
  assert.equal(result.snapshot, snap);
});

test("cancel：可取消状态（active/pending）收口，终态节点不动", () => {
  const snap = snapshot([
    node("a", "active", { phase: "exec" }),
    node("b", "pending", { phase: "exec" }),
    node("c", "completed", { phase: "exec" }),
  ]);
  const result = cancelWorkflowSnapshot(snap, { timestamp: T });

  assert.equal(result.snapshot.status, "cancelled");
  assert.equal(result.snapshot.completedAt, T);
  assert.deepEqual(result.nodeChanges.map((change) => change.nodeId).sort(), [
    "a",
    "b",
  ]);
  const c = result.snapshot.graph.nodes.find((entry) => entry.id === "c");
  assert.equal(c?.status, "completed");
  // activity 全部 closed cancelled（默认快照没有 activity，这里只验 run/phase）。
  assert.deepEqual(result.phaseIds, ["exec"]);
});

test("cancel 幂等：整体终态且 completedAt 相同时再次取消无变化", () => {
  const snap = snapshot([node("a", "cancelled")], [], {
    status: "cancelled",
    completedAt: T,
    phases: [{ phase: "exec", status: "cancelled" }],
  });
  const result = cancelWorkflowSnapshot(snap, { timestamp: T });
  assert.equal(result.changed, false);
});

test("reopen：终态节点回 pending 且计入上限，超限报错", () => {
  const snap = snapshot([node("a", "failed", { phase: "exec" })]);

  const first = reopenWorkflowGraphNode(snap, { nodeId: "a", timestamp: T });
  assert.equal(first.reopenAttempts, 1);
  assert.equal(first.snapshot.graph.nodes[0]?.status, "pending");

  // reopen 后节点是 pending，必须等它再次跑到终态才能再 reopen；
  // reopenAttempts 随节点保留，跨轮累计。
  const failedAgain = {
    ...first.snapshot,
    graph: {
      ...first.snapshot.graph,
      nodes: first.snapshot.graph.nodes.map((entry) =>
        entry.id === "a" ? { ...entry, status: "failed" as const } : entry,
      ),
    },
  };
  const second = reopenWorkflowGraphNode(failedAgain, {
    nodeId: "a",
    timestamp: T,
  });
  assert.equal(second.reopenAttempts, 2);

  // 默认 maxReopens=2，节点第三次失败后必须拒绝。
  const failedThird = {
    ...second.snapshot,
    graph: {
      ...second.snapshot.graph,
      nodes: second.snapshot.graph.nodes.map((entry) =>
        entry.id === "a" ? { ...entry, status: "failed" as const } : entry,
      ),
    },
  };
  assert.throws(
    () => reopenWorkflowGraphNode(failedThird, { nodeId: "a", timestamp: T }),
    /already reopened 2x/,
  );
  assert.throws(
    () => reopenWorkflowGraphNode(snap, { nodeId: "nope", timestamp: T }),
    /not found/,
  );
  assert.throws(
    () =>
      reopenWorkflowGraphNode(snapshot([node("a", "pending")]), {
        nodeId: "a",
        timestamp: T,
      }),
    /Cannot reopen/,
  );
});

test("graph seed：落图 + dependsOn 规范化为边", () => {
  const snap = snapshot([node("base", "completed", { phase: "exec" })], []);
  const result = applyWorkflowGraphSeed(
    snap,
    {
      nodes: [
        { id: "n1", title: "N1", dependsOn: ["base"], prompt: "p1" },
        { id: "n2", title: "N2", dependsOn: ["n1"] },
      ],
      edges: [{ from: "base", to: "n2" }],
    },
    { phase: "exec", timestamp: T },
  );

  assert.equal(result.changed, true);
  assert.equal(result.addedNodes.length, 2);
  assert.equal(result.addedNodes[0]?.kind, "task");
  assert.equal(result.addedNodes[0]?.phase, "exec");
  // 照 ZCode normalizeSeedEdges：先收显式边，再补 dependsOn 派生边。
  const edgeIds = result.addedEdges.map((edge) => `${edge.from}->${edge.to}`);
  assert.deepEqual(edgeIds, ["base->n2", "base->n1", "n1->n2"]);
  const n1 = result.snapshot.graph.nodes.find((entry) => entry.id === "n1");
  assert.equal(n1?.status, "pending");
});

test("graph seed 校验：重复节点 / 自环 / 成环 / 未知端点 全部拒绝", () => {
  const snap = snapshot([node("base", "completed", { phase: "exec" })]);
  const opts = { phase: "exec", timestamp: T };

  assert.throws(
    () =>
      applyWorkflowGraphSeed(
        snap,
        {
          nodes: [
            { id: "n1", title: "A" },
            { id: "n1", title: "B" },
          ],
        },
        opts,
      ),
    /duplicate node/,
  );
  assert.throws(
    () =>
      applyWorkflowGraphSeed(
        snap,
        {
          nodes: [{ id: "n1", title: "A" }],
          edges: [{ from: "n1", to: "n1" }],
        },
        opts,
      ),
    /self-loop/,
  );
  assert.throws(
    () =>
      applyWorkflowGraphSeed(
        snap,
        {
          nodes: [
            { id: "n1", title: "A" },
            { id: "n2", title: "B" },
          ],
          edges: [
            { from: "n1", to: "n2" },
            { from: "n2", to: "n1" },
          ],
        },
        opts,
      ),
    /cycle/,
  );
  assert.throws(
    () =>
      applyWorkflowGraphSeed(
        snap,
        {
          nodes: [{ id: "n1", title: "A" }],
          edges: [{ from: "ghost", to: "n1" }],
        },
        opts,
      ),
    /unknown source node/,
  );
});

test("graph seed collection：引用未知节点拒绝；重复 collection 拒绝", () => {
  const snap = snapshot([node("base", "completed", { phase: "exec" })]);
  const opts = { phase: "exec", timestamp: T };

  assert.throws(
    () =>
      applyWorkflowGraphSeed(
        snap,
        {
          nodes: [{ id: "n1", title: "A" }],
          collections: [{ collectionId: "c1", nodeIds: ["ghost"] }],
        },
        opts,
      ),
    /unknown node/,
  );
  const seeded = applyWorkflowGraphSeed(
    snap,
    {
      nodes: [{ id: "n1", title: "A" }],
      collections: [{ collectionId: "c1" }],
    },
    opts,
  );
  assert.throws(
    () =>
      applyWorkflowGraphSeed(
        seeded.snapshot,
        {
          nodes: [{ id: "n2", title: "B" }],
          collections: [{ collectionId: "c1" }],
        },
        opts,
      ),
    /duplicate collection/,
  );
});

test("node prompt 更新：更新 prompt/title，未知节点与重复更新拒绝", () => {
  const snap = snapshot([
    node("a", "pending", { phase: "exec", prompt: "old" }),
  ]);
  const result = applyWorkflowNodePromptUpdates(
    snap,
    [{ id: "a", prompt: "new prompt", title: "New title" }],
    { phase: "exec", timestamp: T },
  );
  assert.equal(result.changed, true);
  assert.equal(result.updatedNodes[0]?.prompt, "new prompt");
  assert.equal(result.updatedNodes[0]?.title, "New title");

  assert.throws(
    () =>
      applyWorkflowNodePromptUpdates(snap, [{ id: "ghost", prompt: "x" }], {
        phase: "exec",
        timestamp: T,
      }),
    /unknown node/,
  );
  assert.throws(
    () =>
      applyWorkflowNodePromptUpdates(
        snap,
        [
          { id: "a", prompt: "x" },
          { id: "a", prompt: "y" },
        ],
        { phase: "exec", timestamp: T },
      ),
    /duplicate node/,
  );
});

test("调度派生：ready / blocked / 计数", () => {
  const snap = snapshot([
    node("a", "completed"),
    node("b", "active"),
    node("c", "pending", { dependsOn: ["a"] }),
    node("d", "pending", { dependsOn: ["b"] }),
    node("e", "failed"),
  ]);
  const state = deriveWorkflowSchedulerState(snap.graph);

  assert.deepEqual(state.readyNodeIds, ["c"]);
  assert.deepEqual(
    state.blockedNodes.map((entry) => entry.nodeId),
    ["d"],
  );
  assert.deepEqual(state.activeNodeIds, ["b"]);
  assert.deepEqual(state.counts, {
    active: 1,
    blocked: 1,
    completed: 1,
    failed: 1,
    pending: 2,
    ready: 1,
    total: 5,
  });
});

test("边与 dependsOn 合并为入边；终态依赖不再阻塞", () => {
  const snap = snapshot(
    [node("a", "completed"), node("b", "pending")],
    [{ from: "a", to: "b" }],
  );
  const state = deriveWorkflowSchedulerState(snap.graph);
  const b = state.nodes.find((entry) => entry.node.id === "b");
  assert.deepEqual(b?.incoming, ["a"]);
  assert.deepEqual(b?.outgoing, []);
  assert.equal(b?.ready, true);
});

test("orderedReadyExecutableNodes：无 collection 时按依赖序返回全部就绪节点", () => {
  const snap = snapshot([
    node("a", "completed"),
    node("b", "pending", { dependsOn: ["a"] }),
    node("c", "pending"),
  ]);
  const executable = new Set(["a", "b", "c", "d"]);
  const ready = readyExecutableNodes(snap.graph, executable);
  assert.deepEqual(ready.map((n) => n.id).sort(), ["b", "c"]);

  const ordered = orderedReadyExecutableNodes(snap.graph, executable);
  assert.deepEqual(
    ordered.map((n) => n.id),
    ["b", "c"],
  );
});

test("areExecutableNodesComplete：全部终态即完成；未完成返回 false", () => {
  const done = snapshot([node("a", "completed"), node("b", "skipped")]);
  assert.equal(
    areExecutableNodesComplete(done.graph, new Set(["a", "b"]), false),
    true,
  );

  const running = snapshot([node("a", "completed"), node("b", "active")]);
  assert.equal(
    areExecutableNodesComplete(running.graph, new Set(["a", "b"]), false),
    false,
  );

  const cancelledDone = snapshot([node("a", "cancelled")]);
  assert.equal(
    areExecutableNodesComplete(cancelledDone.graph, new Set(["a"]), false),
    true,
  );
});
