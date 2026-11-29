import assert from "node:assert/strict";
import { test } from "node:test";
import {
  WorkflowRunSnapshotSchema,
  type WorkflowEvent,
  type WorkflowRunSnapshot,
  type WorkflowStorePort,
  type WorkflowDefinition,
} from "@vela/shared";
import {
  ExpertWorkflowRuntime,
  createExpertWorkflowDefinition,
  type WorkflowAgentRunner,
} from "../src/workflow/expert/index.js";

/**
 * expert 工作流运行时（ZCode `core/src/workflow/expert/runtime.ts` 宿主接缝）
 * 的行为测试：相位按序推进、critic fail→reopen→重执行、失败暂停与重试恢复、
 * 取消传播。store 用内存假实现，agentRunner 按相位返回脚本化响应。
 */

const T = "2026-01-01T00:00:00.000Z";

// 相位 id 从 definition 派生（不写字面量，避免与调度常量漂移）。
const DEFINITION: WorkflowDefinition = createExpertWorkflowDefinition();
const PHASE = {
  clarify: "clarify",
  taskAnalysis: "task_analysis",
  archDecompose: "arch_decompose",
  envSetup: "env_setup",
  metaPrompt: "meta_prompt",
  graphPhase: DEFINITION.phases.find(
    (item) => item.behavior === "scheduled_graph",
  )!.phase,
  critic: "final_critic",
} as const;

interface StoreState {
  events: WorkflowEvent[];
  graphs: Array<{ runId: string; recordType: string }>;
  snapshots: Map<string, WorkflowRunSnapshot>;
  lastReport?: string;
}

function createFakeStore(state: StoreState) {
  const store: WorkflowStorePort = {
    appendEvent: async (event) => {
      state.events.push(event);
    },
    appendGraphRecord: async (runId, record) => {
      state.graphs.push({ runId, recordType: record.recordType });
    },
    listRuns: async () => [],
    readEvents: async (runId) =>
      state.events.filter((event) => event.runId === runId),
    // retry/resume 经 readLatestRun / readRun 取回快照：从内存 map 反查，
    // latest 取匹配 cwd（可选 kind）的最后写入一条。
    readLatestRun: async (query) => {
      const matches = [...state.snapshots.values()].filter((snapshot) => {
        return (
          (query?.cwd === undefined || snapshot.cwd === query.cwd) &&
          (query?.kind === undefined || snapshot.kind === query.kind)
        );
      });
      return matches.at(-1) ?? null;
    },
    readRun: async (runId) => state.snapshots.get(runId) ?? null,
    writeArtifact: async (_runId, relativePath) => ({
      path: "/tmp/" + relativePath,
      relativePath,
    }),
    writeReport: async (_runId, content) => {
      state.lastReport = content;
      return { path: "/tmp/report.md", relativePath: "report.md" };
    },
    writeSnapshot: async (snapshot) => {
      state.snapshots.set(snapshot.runId, snapshot);
    },
  };
  return store;
}

interface RunnerScript {
  respond?: (input: {
    phase: string;
    runId: string;
    prompt: string;
    callIndex: number;
  }) => string;
  throwOnPhase?: (input: {
    phase: string;
    callIndex: number;
  }) => Error | undefined;
}

function createFakeAgentRunner(
  script: RunnerScript = {},
): WorkflowAgentRunner & { calls: Array<{ phase: string; prompt: string }> } {
  const calls: Array<{ phase: string; prompt: string }> = [];
  return {
    calls,
    run: async (input) => {
      const callIndex = calls.filter(
        (call) => call.phase === input.phase,
      ).length;
      calls.push({ phase: input.phase, prompt: input.prompt });
      const thrown = script.throwOnPhase?.({ phase: input.phase, callIndex });
      if (thrown) throw thrown;
      const response = script.respond?.({
        phase: input.phase,
        runId: input.runId,
        prompt: input.prompt,
        callIndex,
      });
      if (response === undefined) {
        throw new Error("no scripted response for phase " + input.phase);
      }
      return {
        response,
        sessionId: "child-" + input.phase + "-" + String(callIndex),
        model: "test-model",
      };
    },
  };
}

/** critic 响应：verdict JSON。 */
function criticResponse(
  verdict: "pass" | "fail",
  reopenNodeId?: string,
): string {
  return JSON.stringify({
    verdict,
    reasoning: verdict === "pass" ? "all good" : "regression found",
    acceptanceGaps: [],
    ...(verdict === "fail" && reopenNodeId
      ? {
          reopenProposals: [
            { nodeId: reopenNodeId, reason: "needs rework", severity: "major" },
          ],
        }
      : {}),
  });
}

function createRuntime(
  store: WorkflowStorePort,
  runner: WorkflowAgentRunner,
): ExpertWorkflowRuntime {
  let activitySeq = 0;
  return new ExpertWorkflowRuntime({
    agentRunner: runner,
    createActivityId: () => {
      activitySeq += 1;
      return "act-" + String(activitySeq);
    },
    createRunId: () => "wf-expert-test1",
    now: () => new Date(T),
    store,
  });
}

const baseOptions = { cwd: "/tmp/ws", task: "ship the feature" };

test("start 跑完全部相位并完成：agent 相位各一轮，图相位由调度器执行，report 落盘", async () => {
  const state: StoreState = { events: [], graphs: [], snapshots: new Map() };
  const runner = createFakeAgentRunner({
    // critic 相位必须返回 JSON verdict（parseCriticResult 复用 parsePlannerJson，
    // 非 JSON 响应会被当成 planner 数据解析失败抛错）。
    respond: ({ phase }) => {
      if (phase === PHASE.critic) {
        return criticResponse("pass");
      }
      return "artifact of " + phase;
    },
  });
  const runtime = createRuntime(createFakeStore(state), runner);

  const result = await runtime.start(baseOptions);

  assert.equal(result.status, "completed");
  assert.equal(result.snapshot?.status, "completed");
  const phaseCalls = runner.calls.map((call) => call.phase);
  // clarify / task_analysis / arch_decompose / env_setup / meta_prompt 各一轮；
  // 图相位由调度器按节点派发；final_critic 一轮（pass）。
  assert.deepEqual(phaseCalls, [
    PHASE.clarify,
    PHASE.taskAnalysis,
    PHASE.archDecompose,
    PHASE.envSetup,
    PHASE.metaPrompt,
    PHASE.graphPhase,
    PHASE.critic,
  ]);
  const eventTypes = state.events.map((event) => event.type);
  assert.ok(eventTypes.includes("run_started"));
  assert.ok(eventTypes.includes("phase_started"));
  assert.ok(eventTypes.includes("phase_completed"));
  assert.ok(eventTypes.includes("run_completed"));
  assert.ok(eventTypes.includes("critic_passed"));
});

test("critic fail + reopen 提案：重开图节点并重执行，第二轮 pass", async () => {
  const state: StoreState = { events: [], graphs: [], snapshots: new Map() };
  let criticCalls = 0;
  const graphPhase = PHASE.graphPhase;
  const runner = createFakeAgentRunner({
    respond: ({ phase }) => {
      if (phase === PHASE.critic) {
        criticCalls += 1;
        // 重开提案指向真实存在的图节点：图相位自身的 phase 节点完成后
        // status=completed 可重开；不存在的 nodeId 会被 reopenWorkflowGraphNode
        // 拒绝（tryReopenCriticNode 记 critic_failed 后跳过）。
        return criticCalls === 1
          ? criticResponse("fail", "phase:" + graphPhase)
          : criticResponse("pass");
      }
      return "artifact of " + phase;
    },
  });
  const runtime = createRuntime(createFakeStore(state), runner);

  const result = await runtime.start(baseOptions);

  assert.equal(result.status, "completed");
  const criticCallsTotal = runner.calls.filter(
    (call) => call.phase === PHASE.critic,
  ).length;
  assert.equal(criticCallsTotal, 2);
  const eventTypes = state.events.map((event) => event.type);
  assert.ok(eventTypes.includes("critic_failed"));
  assert.ok(eventTypes.includes("node_reopened"));
  // 图相位重跑：首次 + 重开后至少再跑一次。
  const graphCalls = runner.calls.filter(
    (call) => call.phase === graphPhase,
  ).length;
  assert.ok(
    graphCalls >= 2,
    "graph phase should rerun after reopen, got " + String(graphCalls),
  );
});

test("节点执行失败：run 暂停并给出可重试的 failure + recoveryActions", async () => {
  const state: StoreState = { events: [], graphs: [], snapshots: new Map() };
  const graphPhase = PHASE.graphPhase;
  const runner = createFakeAgentRunner({
    throwOnPhase: ({ phase }) => {
      if (phase !== graphPhase) return undefined;
      const boom = new Error("boom");
      Object.assign(boom, { code: "timeout" });
      return boom;
    },
  });
  const runtime = createRuntime(createFakeStore(state), runner);

  const result = await runtime.start(baseOptions);

  assert.equal(result.status, "paused");
  assert.equal(result.snapshot?.status, "paused");
  assert.ok(result.snapshot?.failure);
  // 调度器连续错误达阈值后抛出的暂停包装错误不带原始 code，
  // 失败分型退化为 unknown（ZCode scheduled-phase 包装同语义）。
  assert.equal(result.snapshot?.failure?.kind, "unknown");
  assert.equal(result.snapshot?.failure?.retryable, true);
  assert.ok((result.snapshot?.recoveryActions.length ?? 0) > 0);
  const pausedEvent = state.events.find(
    (event) => event.type === "workflow_paused",
  );
  assert.ok(pausedEvent);
});

test("retry 从 paused 快照复位失败节点并跑完", async () => {
  const state: StoreState = { events: [], graphs: [], snapshots: new Map() };
  const graphPhase = PHASE.graphPhase;
  const runner = createFakeAgentRunner({
    respond: ({ phase }) => {
      if (phase === graphPhase) {
        return "artifact after retry";
      }
      if (phase === PHASE.critic) {
        return criticResponse("pass");
      }
      return "artifact of " + phase;
    },
    // 前 3 次节点报错：attempts 达 maxConsecutiveErrors(=3) 后调度器以
    // error_threshold 暂停；retry 复位 failed 节点后第 4 次调用成功走完。
    throwOnPhase: ({ phase, callIndex }) => {
      if (phase !== graphPhase || callIndex >= 3) return undefined;
      const boom = new Error("boom");
      Object.assign(boom, { code: "timeout" });
      return boom;
    },
  });
  const runtime = createRuntime(createFakeStore(state), runner);

  await runtime.start(baseOptions);
  assert.equal(state.snapshots.get("wf-expert-test1")?.status, "paused");

  const retryResult = await runtime.retry({ cwd: "/tmp/ws" });
  assert.equal(retryResult.status, "completed");
  assert.equal(retryResult.snapshot?.failure, undefined);
});

test("中断传播：快照收敛为 cancelled 并落 run_cancelled 事件", async () => {
  const state: StoreState = { events: [], graphs: [], snapshots: new Map() };
  const controller = new AbortController();
  const graphPhase = PHASE.graphPhase;
  const runner = createFakeAgentRunner({
    respond: ({ phase }) => {
      if (phase === graphPhase) {
        controller.abort(new Error("user stopped"));
      }
      return "artifact of " + phase;
    },
  });
  const runtime = createRuntime(createFakeStore(state), runner);

  const result = await runtime.start({
    ...baseOptions,
    abortSignal: controller.signal,
  });

  assert.equal(result.status, "cancelled");
  const cancelEvent = state.events.find(
    (event) => event.type === "run_cancelled",
  );
  assert.ok(cancelEvent);
});

test("快照始终通过 WorkflowRunSnapshotSchema 校验（相位/图状态同步）", async () => {
  const state: StoreState = { events: [], graphs: [], snapshots: new Map() };
  const runner = createFakeAgentRunner({
    respond: ({ phase }) => {
      if (phase === PHASE.critic) {
        return criticResponse("pass");
      }
      return "artifact of " + phase;
    },
  });
  const runtime = createRuntime(createFakeStore(state), runner);

  const result = await runtime.start(baseOptions);
  const parsed = WorkflowRunSnapshotSchema.parse(result.snapshot);
  assert.equal(parsed.runId, "wf-expert-test1");
  // 相位快照与图节点状态同步：完成时全部 phase 节点 completed。
  for (const phase of parsed.phases) {
    const graphNode = parsed.graph.nodes.find((node) => {
      return node.id === "phase:" + phase.phase;
    });
    if (phase.status === "completed") {
      assert.equal(graphNode?.status, "completed");
    }
  }
});
