import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  NodeWorkflowDefinitionStore,
  NodeWorkflowStore,
} from "@vela/services/node";
import type { WorkflowRunSnapshot } from "@vela/shared";

/**
 * 文件 JSONL workflow 存储（照 ZCode `adapters/src/workflow/index.ts`
 * 的 NodeWorkflowStore）：快照原子写 + index 反查 + JSONL 追加，
 * 以及路径护栏（artifact 逃逸 / definition id 注入必须拒绝）。
 */

const dir = mkdtempSync(join(tmpdir(), "vela-workflow-store-"));
process.on("exit", () => {
  rmSync(dir, { recursive: true, force: true });
});

function snapshotFixture(
  runId: string,
  overrides?: Partial<WorkflowRunSnapshot>,
): WorkflowRunSnapshot {
  const timestamp = "2026-01-01T00:00:00.000Z";
  return {
    activities: [],
    artifacts: [],
    createdAt: timestamp,
    cwd: "/tmp/ws",
    definitionId: "expert-workflow",
    definitionVersion: "1",
    graph: { collections: [], edges: [], nodes: [] },
    kind: "expert",
    phaseOrder: ["clarify", "complete"],
    phases: [
      { phase: "clarify", status: "pending" },
      { phase: "complete", status: "pending" },
    ],
    recoveryActions: [],
    runId,
    schemaVersion: 1,
    sessionLinks: [],
    status: "running",
    strategy: {
      clarify: { confidenceThreshold: 0.8, maxRounds: 3, minRounds: 1 },
      executor: {
        drainingChangeHours: 1,
        frontierTarget: 5,
        maxConcurrentLoops: 4,
        maxConsecutiveErrors: 3,
        maxPlannerRuns: 3,
      },
      finalCritic: { maxIterations: 2 },
      reactLoop: { maxRounds: 3 },
    },
    task: "ship it",
    updatedAt: timestamp,
    ...overrides,
  };
}

function createEvent(runId: string, type: string) {
  return {
    kind: "expert",
    runId,
    timestamp: "2026-01-01T00:00:00.000Z",
    type,
  } as const;
}

test("writeSnapshot → readRun 往返；readLatestRun 取 updatedAt 最新", async () => {
  const store = new NodeWorkflowStore({ rootDir: dir });
  const older = snapshotFixture("wf_a", {
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  const newer = snapshotFixture("wf_b", {
    updatedAt: "2026-01-02T00:00:00.000Z",
  });
  await store.writeSnapshot(older);
  await store.writeSnapshot(newer);

  const loaded = await store.readRun("wf_a");
  assert.ok(loaded);
  assert.equal(loaded.runId, "wf_a");
  assert.equal(loaded.kind, "expert");

  const latest = await store.readLatestRun({ kind: "expert" });
  assert.equal(latest?.runId, "wf_b");

  const missing = await store.readRun("wf_missing");
  assert.equal(missing, null);
});

test("listRuns 按 cwd/kind 过滤并按 updatedAt 倒序", async () => {
  const store = new NodeWorkflowStore({ rootDir: dir });
  const runs = await store.listRuns({ kind: "expert" });
  assert.deepEqual(
    runs.map((run) => run.runId),
    ["wf_b", "wf_a"],
  );

  const limited = await store.listRuns({ limit: 1 });
  assert.equal(limited.length, 1);
  assert.equal(limited[0]?.runId, "wf_b");
});

test("events/graph JSONL 追加与读取", async () => {
  const store = new NodeWorkflowStore({ rootDir: dir });
  await store.appendEvent(createEvent("wf_a", "run_started"));
  await store.appendEvent(createEvent("wf_a", "phase_started"));
  await store.appendEvent(createEvent("wf_b", "run_started"));

  const events = await store.readEvents("wf_a");
  assert.deepEqual(
    events.map((event) => event.type),
    ["run_started", "phase_started"],
  );
  // 未写过的 run 读事件返回空数组，不抛错。
  assert.deepEqual(await store.readEvents("wf_missing"), []);

  await store.appendGraphRecord("wf_a", {
    node: {
      id: "phase:clarify",
      kind: "phase",
      phase: "clarify",
      reopenAttempts: 0,
      status: "pending",
      title: "clarify",
    },
    recordType: "node",
    runId: "wf_a",
    timestamp: "2026-01-01T00:00:00.000Z",
  });
  // graph 记录不做读取端口的断言（读取走 snapshot），只验证写入成功不抛错。
});

test("writeArtifact 路径护栏：越界路径拒绝；合法路径落盘", async () => {
  const store = new NodeWorkflowStore({ rootDir: dir });
  await assert.rejects(
    () => store.writeArtifact("wf_a", "../escape.md", "nope"),
    /must stay inside the run directory/,
  );
  await assert.rejects(
    () => store.writeArtifact("wf_a", "C:\\abs.md", "nope"),
    /must stay inside the run directory/,
  );

  const written = await store.writeArtifact(
    "wf_a",
    "artifacts/clarify.md",
    "# ok",
  );
  assert.equal(written.relativePath, join("artifacts", "clarify.md"));
  const report = await store.writeReport("wf_a", "# report");
  assert.equal(report.relativePath, "report.md");
});

test("definition store：id 注入拒绝，合法 id 未命中返回 null", async () => {
  const definitions = new NodeWorkflowDefinitionStore({ rootDir: dir });
  await assert.rejects(
    () => definitions.readDefinition("../evil"),
    /file-safe name/,
  );
  const missing = await definitions.readDefinition("expert-workflow");
  assert.equal(missing, null);
  // 目录不存在时 listDefinitions 返回空列表，不抛错。
  assert.deepEqual(await definitions.listDefinitions(), []);
});
