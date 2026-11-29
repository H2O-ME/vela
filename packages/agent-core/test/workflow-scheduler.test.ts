import assert from "node:assert/strict";
import { test } from "node:test";
import {
  WorkflowRunSnapshotSchema,
  type WorkflowEvent,
  type WorkflowGraphNode,
  type WorkflowGraphRecord,
  type WorkflowRunSnapshot,
} from "@vela/shared";
import {
  WorkflowGraphScheduler,
  type WorkflowGraphSchedulerDeps,
} from "../src/workflow/scheduler.js";

/**
 * 图调度器（ZCode `apps/zcode-cli/packages/core/src/workflow/scheduler.ts`）
 * 的行为测试：就绪队列派发、并发上限、连续失败熔断、单次失败重试、
 * 死锁暂停、resume 修复与事件流。
 */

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
    strategy: {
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
    },
    phaseOrder: ["exec"],
    phases: [{ phase: "exec", status: "active" }],
    graph: { nodes, edges },
    artifacts: [],
    ...overrides,
  });
}

type NodeBehavior =
  | { kind: "ok"; response?: string }
  | { kind: "fail"; message?: string }
  | { kind: "gate" };

interface Harness {
  deps: WorkflowGraphSchedulerDeps;
  events: WorkflowEvent[];
  records: WorkflowGraphRecord[];
  snapshots: WorkflowRunSnapshot[];
  behaviors: Map<string, NodeBehavior>;
  /** gate 模式下当前挂起的节点集合；从中 delete 即放行。 */
  inFlight: Set<string>;
  stats: { maxConcurrent: number };
}

function createHarness(): Harness {
  const events: WorkflowEvent[] = [];
  const records: WorkflowGraphRecord[] = [];
  const snapshots: WorkflowRunSnapshot[] = [];
  const behaviors = new Map<string, NodeBehavior>();
  const inFlight = new Set<string>();
  const stats = { maxConcurrent: 0 };
  let activityCounter = 0;

  const deps: WorkflowGraphSchedulerDeps = {
    appendEvent: async (event) => {
      events.push(event);
    },
    appendGraphRecord: async (_runId, record) => {
      records.push(record);
    },
    createActivityId: () => `act_${String(++activityCounter)}`,
    now: () => new Date(T),
    runner: {
      run: async (input) => {
        const behavior = behaviors.get(input.node.id) ?? { kind: "ok" };
        if (behavior.kind === "gate") {
          inFlight.add(input.node.id);
          stats.maxConcurrent = Math.max(stats.maxConcurrent, inFlight.size);
          // 轮询等放行：测试从 inFlight delete 即视为该节点完成。
          await new Promise<void>((resolve) => {
            const check = () => {
              if (inFlight.has(input.node.id)) {
                setTimeout(check, 5);
              } else {
                resolve();
              }
            };
            check();
          });
          return { response: "gated", sessionId: `sess_${input.node.id}` };
        }
        if (behavior.kind === "fail") {
          throw new Error(behavior.message ?? `node ${input.node.id} exploded`);
        }
        return {
          response: behavior.response ?? `done: ${input.node.id}`,
          sessionId: `sess_${input.node.id}`,
        };
      },
    },
    writeArtifact: async (_runId, relativePath) => ({
      path: `/tmp/runs/${relativePath}`,
      relativePath,
    }),
    writeSnapshot: async (next) => {
      snapshots.push(next);
    },
  };

  return { behaviors, deps, events, inFlight, records, snapshots, stats };
}

function nodeStatus(
  result: WorkflowRunSnapshot,
  nodeId: string,
): WorkflowGraphNode["status"] {
  const found = result.graph.nodes.find((entry) => entry.id === nodeId);
  assert.ok(found, `node ${nodeId} missing`);
  return found.status;
}

test("线性 DAG：按依赖顺序逐个执行直到 executor_completed", async () => {
  const harness = createHarness();
  const scheduler = new WorkflowGraphScheduler(harness.deps);
  const result = await scheduler.run({
    cwd: "/tmp/ws",
    phase: "exec",
    snapshot: snapshot(
      [node("a", "pending"), node("b", "pending"), node("c", "pending")],
      [
        { from: "a", to: "b" },
        { from: "b", to: "c" },
      ],
    ),
  });

  assert.equal(result.status, "completed");
  assert.equal(result.reason, "completed");
  assert.equal(nodeStatus(result.snapshot, "a"), "completed");
  assert.equal(nodeStatus(result.snapshot, "b"), "completed");
  assert.equal(nodeStatus(result.snapshot, "c"), "completed");

  const types = harness.events.map((event) => event.type);
  assert.ok(types.includes("executor_completed"));
  assert.equal(types.filter((type) => type === "node_started").length, 3);
  assert.equal(types.filter((type) => type === "node_completed").length, 3);
  // 每个节点的 response 都落过 artifact。
  assert.ok(result.snapshot.artifacts.length >= 3);
  assert.ok(
    result.snapshot.artifacts.every((artifact) => artifact.phase === "exec"),
  );
});

test("并发上限：maxConcurrentLoops=2 时同时在跑的节点不超过 2", async () => {
  const harness = createHarness();
  for (const id of ["a", "b", "c", "d"]) {
    harness.behaviors.set(id, { kind: "gate" });
  }
  const scheduler = new WorkflowGraphScheduler(harness.deps);
  const running = scheduler.run({
    cwd: "/tmp/ws",
    phase: "exec",
    snapshot: snapshot([
      node("a", "pending"),
      node("b", "pending"),
      node("c", "pending"),
      node("d", "pending"),
    ]),
  });

  // 等前两个节点进入 gate 后放行，后续节点仍受并发上限约束。
  await new Promise((resolve) => setTimeout(resolve, 120));
  for (const id of ["a", "b", "c", "d"]) {
    harness.behaviors.set(id, { kind: "ok" });
    harness.inFlight.delete(id);
  }
  const result = await running;
  assert.equal(result.status, "completed");
  assert.equal(harness.stats.maxConcurrent, 2);
});

test("连续失败达到 maxConsecutiveErrors：paused（error_threshold）", async () => {
  // maxConcurrentLoops=1：a 串行烧完重试次数落 failed（终态），
  // b 保持 pending（非终态）→ 完成检查不命中 → 熔断检查命中 paused。
  // 若全部节点都终态，ZCode 语义下完成检查优先于熔断检查。
  const harness = createHarness();
  harness.behaviors.set("a", { kind: "fail" });
  harness.behaviors.set("b", { kind: "fail" });
  const scheduler = new WorkflowGraphScheduler(harness.deps);
  const result = await scheduler.run({
    cwd: "/tmp/ws",
    phase: "exec",
    snapshot: snapshot([node("a", "pending"), node("b", "pending")], [], {
      strategy: {
        clarify: { confidenceThreshold: 0.8, maxRounds: 3, minRounds: 1 },
        executor: {
          drainingChangeHours: 1,
          frontierTarget: 3,
          maxConcurrentLoops: 1,
          maxConsecutiveErrors: 2,
          maxPlannerRuns: 10,
        },
        finalCritic: { maxIterations: 3 },
        reactLoop: { maxRounds: 30 },
      },
    }),
  });

  assert.equal(result.status, "paused");
  assert.equal(result.reason, "error_threshold");
  assert.equal(nodeStatus(result.snapshot, "a"), "failed");
  assert.equal(nodeStatus(result.snapshot, "b"), "pending");
  const paused = harness.events.find(
    (event) => event.type === "executor_paused",
  );
  assert.ok(paused);
  const types = harness.events.map((event) => event.type);
  // a 失败两次（1 次 pending 回落 + 1 次终态 failed）。
  assert.equal(types.filter((type) => type === "node_failed").length, 2);
});

test("单次失败回落 pending 并自动重试成功", async () => {
  const harness = createHarness();
  // 第一次调用直接抛错，之后走默认 ok：验证 retry 语义。
  const originalRun = harness.deps.runner.run.bind(harness.deps.runner);
  let flakyCalls = 0;
  harness.deps.runner = {
    run: async (input) => {
      flakyCalls += 1;
      if (input.node.id === "flaky" && flakyCalls === 1) {
        throw new Error("transient");
      }
      return originalRun(input);
    },
  };
  const scheduler = new WorkflowGraphScheduler(harness.deps);
  const result = await scheduler.run({
    cwd: "/tmp/ws",
    phase: "exec",
    snapshot: snapshot([node("flaky", "pending")]),
  });

  assert.equal(result.status, "completed");
  assert.equal(nodeStatus(result.snapshot, "flaky"), "completed");
  assert.equal(result.snapshot.graph.nodes[0]?.attempts, 1);
  const failed = harness.events.find((event) => event.type === "node_failed");
  assert.ok(failed?.payload?.retry === true);
});

test("可执行集合外的 pending 依赖导致死锁暂停（deadlock）", async () => {
  const harness = createHarness();
  const scheduler = new WorkflowGraphScheduler(harness.deps);
  const result = await scheduler.run({
    cwd: "/tmp/ws",
    phase: "exec",
    snapshot: snapshot(
      [node("ext", "pending"), node("waiter", "pending")],
      [{ from: "ext", to: "waiter" }],
    ),
    executableNodeIds: ["waiter"],
  });

  assert.equal(result.status, "paused");
  assert.equal(result.reason, "deadlock");
  assert.equal(nodeStatus(result.snapshot, "waiter"), "pending");
  const paused = harness.events.find(
    (event) => event.type === "executor_paused",
  );
  assert.ok(paused);
  assert.deepEqual(
    (paused?.payload?.blockedNodes as Array<{ nodeId: string }>)?.map(
      (entry) => entry.nodeId,
    ),
    ["waiter"],
  );
});

test("resume 修复：启动前把陈旧 active 节点重置并落盘", async () => {
  const harness = createHarness();
  const scheduler = new WorkflowGraphScheduler(harness.deps);
  const result = await scheduler.run({
    cwd: "/tmp/ws",
    phase: "exec",
    snapshot: snapshot(
      [node("stale", "active"), node("ok", "pending")],
      [{ from: "stale", to: "ok" }],
    ),
  });

  assert.equal(result.status, "completed");
  // 第一次 writeSnapshot 来自 resume 修复（stale → pending）。
  assert.ok(harness.snapshots.length >= 1);
  const firstWritten = harness.snapshots[0];
  assert.equal(
    firstWritten?.graph.nodes.find((entry) => entry.id === "stale")?.status,
    "pending",
  );
  // 陈旧节点的 activity 被 close cancelled；新 activity 正常完成。
  assert.ok(
    result.snapshot.activities.every(
      (activity) =>
        !(activity.nodeId === "stale" && activity.status === "active"),
    ),
  );
});

test("frontier_changed 有去重：稳定态不再重复发出", async () => {
  const harness = createHarness();
  const scheduler = new WorkflowGraphScheduler(harness.deps);
  await scheduler.run({
    cwd: "/tmp/ws",
    phase: "exec",
    snapshot: snapshot(
      [node("a", "pending"), node("b", "pending")],
      [{ from: "a", to: "b" }],
    ),
  });
  const frontierEvents = harness.events.filter(
    (event) => event.type === "frontier_changed",
  );
  // JSON key 去重保证同一 frontier 不重复发；具体次数随派发节奏而异。
  assert.ok(frontierEvents.length >= 1 && frontierEvents.length <= 6);
});
