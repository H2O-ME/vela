import type { ServiceAccess } from "@vela/client";
import type {
  WorkflowEvent,
  WorkflowRunSnapshot,
  WorkflowRunStatus,
} from "@vela/shared";
import { describeError } from "../lib/errors.js";
import type {
  WorkbenchActions,
  WorkbenchState,
  WorkflowRunProgress,
} from "./workbenchTypes.js";

/**
 * workflow 动作（expert 线；对位 ZCode CLI 的 `/expert` 命令段与 workflow facade）。
 *
 * 状态所有权在 Host：runtime 持有快照、NodeWorkflowStore 落盘，这里只是
 * 「事件流 + 命令返回值」的进度投影。UI 不推导工作流状态机，也不缓存
 * 中间态——任何与 Host 不一致的投影都由下一次 status/事件纠正。
 */

type Get = () => WorkbenchState & WorkbenchActions;
type Set = (partial: Partial<WorkbenchState & WorkbenchActions>) => void;

/** 事件尾上限：popover 只渲染最近若干条，避免长跑 run 无限增长。 */
const EVENT_TAIL_LIMIT = 30;

const TERMINAL_STATUSES: ReadonlySet<WorkflowRunStatus> = new Set([
  "completed",
  "failed",
  "cancelled",
]);

/**
 * 未知 run 的补帧去重（renderer 重载后 Host 仍在跑）：
 * 同一 runId 只补一次快照，失败也不再重试（下一次事件会重新触发）。
 */
let autoRefreshRunId: string | null = null;

/** 事件类型 → run 状态。非状态类事件（phase/node/planner）返回 undefined。 */
function statusFromEvent(
  type: WorkflowEvent["type"],
): WorkflowRunStatus | undefined {
  switch (type) {
    case "run_started":
    case "workflow_retry_started":
      return "running";
    case "run_completed":
      return "completed";
    case "run_failed":
      return "failed";
    case "workflow_paused":
      return "paused";
    case "run_cancelled":
      return "cancelled";
    default:
      return undefined;
  }
}

/** 快照投影：当前阶段取 active 的 phase，没有则取最后一个已完成的（暂停/结束态）。 */
function projectSnapshot(snapshot: WorkflowRunSnapshot): WorkflowRunProgress {
  const active = snapshot.phases.find((phase) => phase.status === "active");
  const completed = [...snapshot.phases]
    .reverse()
    .find((phase) => phase.status === "completed");
  return {
    kind: snapshot.kind,
    phase: active?.phase ?? completed?.phase ?? null,
    runId: snapshot.runId,
    sessionId: snapshot.sessionId,
    status: snapshot.status,
    task: snapshot.task,
  };
}

export function workflowActions(
  set: Set,
  get: Get,
  requireServices: () => ServiceAccess,
): Pick<
  WorkbenchActions,
  | "startExpertWorkflow"
  | "refreshWorkflowStatus"
  | "cancelWorkflow"
  | "retryWorkflow"
  | "resumeWorkflow"
  | "dismissWorkflow"
  | "applyWorkflowEvent"
> {
  /** 胶囊上的按钮作用于可见 run；`/expert <subcommand> [runId]` 可显式指定。 */
  function targetRunId(explicit?: string): string | undefined {
    return explicit ?? get().workflowRun?.runId;
  }

  /** 命令返回值 → 投影；成功即清掉手动关闭标记（用户又主动操作了这个 run）。 */
  function applyResult(result: {
    runId?: string;
    snapshot?: WorkflowRunSnapshot;
    status?: WorkflowRunStatus;
  }): void {
    if (!result.snapshot) return;
    set({
      workflowDismissedRunId:
        get().workflowDismissedRunId === result.snapshot.runId
          ? null
          : get().workflowDismissedRunId,
      workflowRun: projectSnapshot(result.snapshot),
    });
  }

  function runCommand(
    run: (
      services: ServiceAccess,
      runId?: string,
    ) => Promise<{
      runId?: string;
      snapshot?: WorkflowRunSnapshot;
      status?: WorkflowRunStatus;
    }>,
  ): Promise<void> {
    const runId = targetRunId();
    return run(requireServices(), runId)
      .then(applyResult)
      .catch((error: unknown) => set({ errorMessage: describeError(error) }));
  }

  return {
    async startExpertWorkflow(task) {
      const sessionId = get().activeSessionId;
      const trimmed = task.trim();
      if (!sessionId || trimmed.length === 0) return false;
      try {
        const result = await requireServices().workflowService.start({
          sessionId,
          task: trimmed,
        });
        // 新 run 一律接管胶囊：清事件尾与手动关闭标记（旧 run 的事件不再相关）。
        set({
          workflowDismissedRunId: null,
          workflowEvents: [],
          workflowRun: result.snapshot
            ? projectSnapshot(result.snapshot)
            : {
                kind: "expert",
                phase: null,
                runId: result.runId ?? "",
                sessionId,
                status: result.status ?? "running",
                task: trimmed,
              },
        });
        return true;
      } catch (error) {
        set({ errorMessage: describeError(error) });
        return false;
      }
    },

    async refreshWorkflowStatus(inputRunId) {
      const runId = targetRunId(inputRunId);
      try {
        const result = await requireServices().workflowService.status({
          ...(runId ? { runId } : {}),
        });
        if (!result?.snapshot) {
          // 没有任何 run：清掉空壳投影即可，不报错（`/expert` 首次使用是常态）。
          // 指定了 runId 时不清理：快照可能还没落盘，事件投影比"空"更接近事实。
          if (!runId) set({ workflowRun: null });
          return;
        }
        // 显式刷新 = 用户要看这个 run：即使之前手动关闭也重新展示。
        set({
          workflowDismissedRunId: null,
          workflowRun: projectSnapshot(result.snapshot),
        });
      } catch (error) {
        set({ errorMessage: describeError(error) });
      }
    },

    cancelWorkflow: (runId) =>
      runCommand((services, target) =>
        services.workflowService.cancel({
          ...(target ? { runId: target } : {}),
        }),
      ),

    retryWorkflow: (runId) =>
      runCommand((services, target) =>
        services.workflowService.retry({
          ...(target ? { runId: target } : {}),
        }),
      ),

    resumeWorkflow: (runId) =>
      runCommand((services, target) =>
        services.workflowService.resume({
          ...(target ? { runId: target } : {}),
        }),
      ),

    dismissWorkflow() {
      const runId = get().workflowRun?.runId ?? get().workflowDismissedRunId;
      set({
        workflowDismissedRunId: runId ?? null,
        workflowEvents: [],
        workflowRun: null,
      });
    },

    applyWorkflowEvent(event) {
      const state = get();
      // 手动关闭后该 run 的后续事件直接丢弃：否则 pause/complete 会把胶囊又弹回来。
      if (event.runId === state.workflowDismissedRunId) return;

      const events = [...state.workflowEvents, event].slice(-EVENT_TAIL_LIMIT);
      const current = state.workflowRun;
      // 非终态 run 收到另一个 run 的迟到事件：只留事件尾，不把投影切走。
      // `run_started` 例外——它是"确实有新的 run 开始"的权威信号（同一 Host 内
      // 不会并发跑多个 run，迟到事件不会伪造它）。
      if (
        current &&
        current.runId !== event.runId &&
        !TERMINAL_STATUSES.has(current.status) &&
        event.type !== "run_started"
      ) {
        set({ workflowEvents: events });
        return;
      }

      const status =
        statusFromEvent(event.type) ??
        (current?.runId === event.runId ? current.status : "running");
      const next: WorkflowRunProgress =
        current?.runId === event.runId
          ? {
              ...current,
              phase: event.phase ?? current.phase,
              status,
            }
          : {
              // 没有快照的 run（renderer 重载 / 后台续跑）：先给事件投影，
              // task 由下面的 status 补帧填上。
              kind: event.kind,
              phase: event.phase ?? null,
              runId: event.runId,
              status,
              task: "",
            };

      set({
        workflowDismissedRunId: null,
        workflowEvents: events,
        workflowRun: next,
      });

      // 未知 run 的第一条事件：补一次快照拿 task / 阶段顺序，避免胶囊显示空任务。
      if (!current || current.runId !== event.runId) {
        if (autoRefreshRunId !== event.runId) {
          autoRefreshRunId = event.runId;
          void get().refreshWorkflowStatus(event.runId);
        }
      }
    },
  };
}
