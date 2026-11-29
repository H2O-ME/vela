import assert from "node:assert/strict";
import { test } from "node:test";
import type { ServiceAccess } from "@vela/client";
import type { WorkflowEvent, WorkflowRunSnapshot } from "@vela/shared";
import {
  parseAppSlashCommandInput,
  splitFirstToken,
  type AppSlashCommand,
} from "../src/lib/composerSlashCommands.js";
import { workflowActions } from "../src/store/workflowActions.js";
import type {
  WorkbenchActions,
  WorkbenchState,
} from "../src/store/workbenchTypes.js";

/**
 * workflow 进度投影与斜杠命令解析的单元测试。
 *
 * 这两处是 expert 线在 renderer 侧的全部逻辑：命令解析决定 `/expert 任务`
 * 是否被当消息发走；事件投影决定胶囊显示什么、终态后是否还会被迟到事件复活。
 */

function event(
  type: WorkflowEvent["type"],
  runId: string,
  phase?: string,
): WorkflowEvent {
  return {
    kind: "expert",
    runId,
    timestamp: "2026-11-29T10:00:00.000Z",
    type,
    ...(phase ? { phase } : {}),
  };
}

/** 最小快照：投影只读 kind/status/task/runId/phases，其余字段与断言无关。 */
function snapshot(
  runId: string,
  status: WorkflowRunSnapshot["status"],
  phases: WorkflowRunSnapshot["phases"] = [],
): WorkflowRunSnapshot {
  return {
    kind: "expert",
    phaseOrder: phases.map((phase) => phase.phase),
    phases,
    runId,
    schemaVersion: 1,
    status,
    task: "ship it",
    updatedAt: "2026-11-29T10:00:00.000Z",
  } as unknown as WorkflowRunSnapshot;
}

function createHarness(options?: {
  status?: () => Promise<{ snapshot?: WorkflowRunSnapshot } | null>;
}) {
  const services = {
    workflowService: {
      status: options?.status ?? (async () => null),
    },
  } as unknown as ServiceAccess;
  const state = {
    errorMessage: null,
    workflowDismissedRunId: null,
    workflowEvents: [],
    workflowRun: null,
  } as unknown as WorkbenchState & WorkbenchActions;
  const set = (partial: Partial<WorkbenchState & WorkbenchActions>): void => {
    Object.assign(state, partial);
  };
  Object.assign(
    state,
    workflowActions(
      set,
      () => state,
      () => services,
    ),
  );
  return state;
}

test("run_started 建起投影，phase_started 只换阶段不改状态", () => {
  const state = createHarness();
  state.applyWorkflowEvent(event("run_started", "wf_1"));
  assert.equal(state.workflowRun?.status, "running");
  assert.equal(state.workflowRun?.runId, "wf_1");

  state.applyWorkflowEvent(event("phase_started", "wf_1", "arch_decompose"));
  assert.equal(state.workflowRun?.status, "running");
  assert.equal(state.workflowRun?.phase, "arch_decompose");
});

test("终态事件收敛状态；手动关闭后同一 run 的迟到事件不再复活胶囊", () => {
  const state = createHarness();
  state.applyWorkflowEvent(event("run_started", "wf_1"));
  state.applyWorkflowEvent(event("run_completed", "wf_1"));
  assert.equal(state.workflowRun?.status, "completed");

  state.dismissWorkflow();
  assert.equal(state.workflowRun, null);
  assert.equal(state.workflowDismissedRunId, "wf_1");

  state.applyWorkflowEvent(event("workflow_paused", "wf_1"));
  assert.equal(state.workflowRun, null);
  assert.equal(state.workflowDismissedRunId, "wf_1");
});

test("新 run 的事件清掉关闭标记并接管投影；旧 run 迟到事件在运行中不切走", () => {
  const state = createHarness();
  state.applyWorkflowEvent(event("run_started", "wf_1"));
  state.applyWorkflowEvent(event("run_started", "wf_2"));
  assert.equal(state.workflowRun?.runId, "wf_2");

  // wf_2 仍在运行：wf_1 的迟到事件只进事件尾。
  state.applyWorkflowEvent(event("run_completed", "wf_1"));
  assert.equal(state.workflowRun?.runId, "wf_2");
  assert.equal(state.workflowRun?.status, "running");
  assert.equal(state.workflowEvents.at(-1)?.runId, "wf_1");
});

test("事件尾最多保留 30 条", () => {
  const state = createHarness();
  state.applyWorkflowEvent(event("run_started", "wf_1"));
  for (let index = 0; index < 40; index += 1) {
    state.applyWorkflowEvent(event("node_started", "wf_1"));
  }
  assert.equal(state.workflowEvents.length, 30);
});

test("refreshWorkflowStatus 用快照校正投影（active 阶段优先，否则最后一个已完成）", async () => {
  const state = createHarness({
    status: async () => ({
      snapshot: snapshot("wf_1", "paused", [
        { phase: "clarify", status: "completed" },
        { phase: "task_analysis", status: "active" },
      ]),
    }),
  });
  await state.refreshWorkflowStatus();
  assert.equal(state.workflowRun?.status, "paused");
  assert.equal(state.workflowRun?.phase, "task_analysis");
  assert.equal(state.workflowRun?.task, "ship it");
});

test("parseAppSlashCommandInput 只拦截带参数命令，并原样保留任务文本", () => {
  const commands: AppSlashCommand[] = [
    { value: "new", description: "", run: () => undefined },
    {
      value: "expert",
      description: "",
      takesArguments: true,
      run: () => undefined,
    },
  ];

  assert.deepEqual(parseAppSlashCommandInput("/expert fix cache", commands), {
    args: "fix cache",
    command: commands[1],
  });
  assert.deepEqual(parseAppSlashCommandInput("/expert", commands), {
    args: "",
    command: commands[1],
  });
  // 未声明 takesArguments 的命令走原来的面板路径，不在提交时拦截。
  assert.equal(parseAppSlashCommandInput("/new", commands), null);
  assert.equal(parseAppSlashCommandInput("普通消息", commands), null);
  assert.equal(parseAppSlashCommandInput("/unknown x", commands), null);
});

test("splitFirstToken 按第一个空白拆分", () => {
  assert.deepEqual(splitFirstToken("status wf_1"), {
    head: "status",
    rest: "wf_1",
  });
  assert.deepEqual(splitFirstToken("stop"), { head: "stop", rest: "" });
  assert.deepEqual(splitFirstToken("fix  cache"), {
    head: "fix",
    rest: "cache",
  });
});
