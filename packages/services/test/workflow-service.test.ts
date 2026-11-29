import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createExpertWorkflowDefinition } from "@vela/agent-core";
import { NodeWorkflowStore, WorkflowService } from "@vela/services/node";
import type {
  WorkflowAgentRunner,
  WorkflowAgentRunResult,
} from "@vela/agent-core";
import type { WorkflowEvent, WorkflowRunStatus } from "@vela/shared";

/**
 * workflow 服务（expert 线宿主）行为测试：后台启动、事件流、status/retry/
 * cancel 的 latest 语义。store 用真实 NodeWorkflowStore（临时目录），
 * agentRunner 按相位返回脚本化响应。
 */

const dir = mkdtempSync(join(tmpdir(), "vela-workflow-service-"));
process.on("exit", () => {
  rmSync(dir, { recursive: true, force: true });
});

// 相位 id 从 definition 派生，避免与共享枚举漂移。
const DEFINITION = createExpertWorkflowDefinition();
const PHASE_CRITIC = "final_critic";

function criticResponse(verdict: "pass" | "fail"): string {
  return JSON.stringify({
    reasoning: verdict === "pass" ? "all good" : "gaps found",
    verdict,
  });
}

function createFakeRunner(
  respond: (input: { phase: string }) => string,
): WorkflowAgentRunner {
  return {
    run: async (input): Promise<WorkflowAgentRunResult> => ({
      model: "test-model",
      response: respond({ phase: input.phase }),
      sessionId: "child-" + input.activityId,
    }),
  };
}

function createService(runner: WorkflowAgentRunner): WorkflowService {
  return new WorkflowService({
    agentRunner: runner,
    resolveParentCwd: (sessionId) =>
      sessionId === "ses_parent" ? "/tmp/ws" : null,
    store: new NodeWorkflowStore({ rootDir: dir }),
  });
}

async function waitForStatus(
  service: WorkflowService,
  predicate: (status: WorkflowRunStatus) => boolean,
): Promise<void> {
  const deadline = Date.now() + 5000;
  for (;;) {
    const result = await service.status({});
    if (result?.status && predicate(result.status)) return;
    if (Date.now() > deadline) {
      // 失败诊断：带出 runId / task / 暂停原因（跨测试共享 store 的
      // latest 语义是这里最可能的坑）。
      throw new Error(
        "waitForStatus timeout, last=" +
          JSON.stringify({
            runId: result?.runId,
            status: result?.status,
            pauseReason: result?.snapshot?.pauseReason,
            task: result?.snapshot?.task,
          }),
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** completeRun 先写 completed 快照再发 run_completed 事件（ZCode 同顺序），
 * status 轮询可能领先事件一个 tick：断言事件前先等事件流收敛。 */
async function waitForEvent(
  events: WorkflowEvent[],
  type: WorkflowEvent["type"],
): Promise<void> {
  const deadline = Date.now() + 2000;
  for (;;) {
    if (events.some((event) => event.type === type)) return;
    if (Date.now() > deadline) {
      throw new Error(
        "waitForEvent timeout: " +
          type +
          " not in " +
          JSON.stringify(events.map((event) => event.type)),
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

test("start 后台启动 → 事件流收到 run 事件 → status 收敛为 completed", async () => {
  const service = createService(
    createFakeRunner(({ phase }) => {
      if (phase === PHASE_CRITIC) return criticResponse("pass");
      return "artifact of " + phase;
    }),
  );

  const events: WorkflowEvent[] = [];
  const subscription = service.onDynamicWorkflowEvent()((event) => {
    events.push(event);
  });

  const started = await service.start({
    sessionId: "ses_parent",
    task: "ship the feature",
  });
  assert.equal(started.status, "running");
  assert.ok(started.runId);

  await waitForStatus(service, (status) => status === "completed");
  await waitForEvent(events, "run_started");
  await waitForEvent(events, "run_completed");
  subscription.dispose();

  const list = await service.list();
  assert.equal(list.length, 1);
  assert.equal(list[0]?.status, "completed");
  assert.equal(list[0]?.task, "ship the feature");

  const eventsByRun = await service.readEvents({ runId: started.runId! });
  assert.ok(eventsByRun.length >= events.length - 1);
});

test("unknown runId 的 status 返回 null；未配置会话的 start 同步抛错", async () => {
  const service = createService(
    createFakeRunner(({ phase }) => "artifact of " + phase),
  );
  assert.equal(await service.status({ runId: "wf_none" }), null);
  await assert.rejects(
    () => service.start({ sessionId: "ses_missing", task: "x" }),
    /session\.not-found/,
  );
});

test("cancel 取消运行中的 run：状态收敛为 cancelled 且落 run_cancelled", async () => {
  const service = createService({
    run: (input) =>
      new Promise<WorkflowAgentRunResult>((_resolve, reject) => {
        const abort = (): void =>
          reject(
            input.abortSignal?.reason instanceof Error
              ? input.abortSignal.reason
              : new Error("Workflow aborted"),
          );
        if (input.abortSignal?.aborted) abort();
        else
          input.abortSignal?.addEventListener("abort", abort, { once: true });
      }),
  });

  const started = await service.start({
    sessionId: "ses_parent",
    task: "long task",
  });
  assert.equal(started.status, "running");

  const cancelled = await service.cancel({});
  assert.equal(cancelled.status, "cancelled");
  await waitForStatus(service, (status) => status === "cancelled");

  const events = await service.readEvents({ runId: cancelled.runId! });
  assert.ok(events.some((event) => event.type === "run_cancelled"));
});

test("retry 在未暂停的 run 上返回原状态；latest 语义读最近一次 run", async () => {
  const service = createService(
    createFakeRunner(({ phase }) => {
      if (phase === PHASE_CRITIC) return criticResponse("pass");
      return "artifact of " + phase;
    }),
  );
  const started = await service.start({
    sessionId: "ses_parent",
    task: "retry flow",
  });
  await waitForStatus(service, (status) => status === "completed");

  // completed 的 run retry 幂等返回终态（ZCode retryWorkflow 同语义）。
  const retried = await service.retry({ runId: started.runId });
  assert.equal(retried.status, "completed");

  // cancel({}) 不带 runId：取最近一次 run。
  const latestStatus = await service.status({});
  assert.equal(latestStatus?.runId, started.runId);
});
