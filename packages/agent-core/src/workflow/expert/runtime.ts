import {
  cancelWorkflowSnapshot,
  reconcileWorkflowSnapshotForResume,
} from "../lifecycle.js";
import { formatExpertWorkflowStatus } from "./formatters.js";
import { isTerminalStatus } from "./ids.js";
import { WorkflowRuntimeContext, lifecyclePayload } from "./runtime-context.js";
import { prepareSnapshotForRetry } from "./retry-state.js";
import { continueRun } from "./run-loop.js";
import type {
  WorkflowCommandResult,
  WorkflowEventsOptions,
  WorkflowListOptions,
  WorkflowLookupOptions,
  WorkflowRetryOptions,
  WorkflowRunOptions,
  WorkflowRuntimeDeps,
} from "./types.js";
import type {
  WorkflowEvent,
  WorkflowRunListItem,
  WorkflowRunSnapshot,
} from "@vela/shared";

export class ExpertWorkflowRuntime {
  private readonly ctx: WorkflowRuntimeContext;

  constructor(deps: WorkflowRuntimeDeps) {
    this.ctx = new WorkflowRuntimeContext(deps);
  }

  async start(options: WorkflowRunOptions): Promise<WorkflowCommandResult> {
    const snapshot = this.ctx.createInitialSnapshot(options);
    await this.ctx.store.writeSnapshot(snapshot, {
      signal: options.abortSignal,
    });
    await this.ctx.writeInitialGraph(snapshot, options.abortSignal);
    await this.ctx.appendEvent(snapshot.runId, "run_started", {
      message: `${this.ctx.definition.title} started.`,
      signal: options.abortSignal,
    });

    const runAbort = this.ctx.registerRunAbortSignal(
      snapshot.runId,
      options.abortSignal,
    );
    try {
      return await continueRun(this.ctx, snapshot, {
        ...options,
        abortSignal: runAbort.signal,
      });
    } finally {
      runAbort.dispose();
    }
  }

  async startBackground(
    options: WorkflowRunOptions,
  ): Promise<WorkflowCommandResult> {
    const snapshot = this.ctx.createInitialSnapshot(options);
    await this.ctx.store.writeSnapshot(snapshot, {
      signal: options.abortSignal,
    });
    await this.ctx.writeInitialGraph(snapshot, options.abortSignal);
    await this.ctx.appendEvent(snapshot.runId, "run_started", {
      message: `${this.ctx.definition.title} started.`,
      signal: options.abortSignal,
    });

    const running = this.ctx.updateSnapshot(snapshot, {
      startedAt: snapshot.startedAt ?? this.ctx.timestamp(),
      status: "running",
    });
    await this.ctx.store.writeSnapshot(running, {
      signal: options.abortSignal,
    });

    const runAbort = this.ctx.registerRunAbortSignal(
      snapshot.runId,
      options.abortSignal,
    );
    void continueRun(this.ctx, running, {
      ...options,
      abortSignal: runAbort.signal,
    })
      .catch(async (error) => {
        if (runAbort.signal.aborted) return;
        await this.ctx.appendEvent(snapshot.runId, "run_failed", {
          message: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        runAbort.dispose();
      });

    return {
      response: formatExpertWorkflowStatus(running),
      runId: running.runId,
      snapshot: running,
      status: running.status,
      traceId: running.traceId,
    };
  }

  async resume(options: WorkflowLookupOptions): Promise<WorkflowCommandResult> {
    const snapshot = await this.ctx.resolveSnapshot(options);
    if (!snapshot) {
      return {
        response: "No expert workflow found.",
      };
    }
    if (isTerminalStatus(snapshot.status)) {
      return {
        response: formatExpertWorkflowStatus(snapshot),
        runId: snapshot.runId,
        snapshot,
        status: snapshot.status,
        traceId: snapshot.traceId,
      };
    }

    const resumeRepair = reconcileWorkflowSnapshotForResume(snapshot, {
      timestamp: this.ctx.timestamp(),
    });
    const resumed = {
      ...resumeRepair.snapshot,
      status: "running" as const,
      updatedAt: this.ctx.timestamp(),
    };
    await this.ctx.store.writeSnapshot(resumed, {
      signal: options.abortSignal,
    });
    await this.ctx.appendLifecycleGraphChanges(
      resumed,
      resumeRepair.nodeChanges,
      options.abortSignal,
    );
    if (resumeRepair.changed) {
      await this.ctx.appendEvent(resumed.runId, "graph_updated", {
        message: "Workflow resume repaired stale active work.",
        payload: lifecyclePayload(resumeRepair),
        signal: options.abortSignal,
      });
    }

    const runAbort = this.ctx.registerRunAbortSignal(
      resumed.runId,
      options.abortSignal,
    );
    try {
      return await continueRun(this.ctx, resumed, {
        abortSignal: runAbort.signal,
        cwd: resumed.cwd,
        sessionId: resumed.sessionId,
        task: resumed.task,
      });
    } finally {
      runAbort.dispose();
    }
  }

  async status(options: WorkflowLookupOptions): Promise<WorkflowCommandResult> {
    const snapshot = await this.ctx.resolveSnapshot(options);
    if (!snapshot) {
      return {
        response: "No expert workflow found.",
      };
    }
    return {
      reportPath: snapshot.reportPath,
      response: formatExpertWorkflowStatus(snapshot),
      runId: snapshot.runId,
      snapshot,
      status: snapshot.status,
      traceId: snapshot.traceId,
    };
  }

  async retry(options: WorkflowRetryOptions): Promise<WorkflowCommandResult> {
    const snapshot = await this.ctx.resolveSnapshot(options);
    if (!snapshot) {
      return {
        response: "No expert workflow found.",
      };
    }
    if (snapshot.status === "completed" || snapshot.status === "cancelled") {
      return {
        response: formatExpertWorkflowStatus(snapshot),
        runId: snapshot.runId,
        snapshot,
        status: snapshot.status,
        traceId: snapshot.traceId,
      };
    }

    const prepared = prepareSnapshotForRetry(this.ctx, snapshot, options);
    await this.ctx.store.writeSnapshot(prepared.snapshot, {
      signal: options.abortSignal,
    });
    await this.ctx.appendLifecycleGraphChanges(
      prepared.snapshot,
      prepared.nodeChanges,
      options.abortSignal,
    );
    await this.ctx.appendEvent(
      prepared.snapshot.runId,
      "workflow_retry_started",
      {
        message: `${this.ctx.definition.title} retry started.`,
        payload: {
          activityId: options.activityId,
          nodeId: options.nodeId,
          phase: options.phase ?? prepared.snapshot.currentPhase,
          resetNodeIds: prepared.nodeChanges.map((change) => change.nodeId),
        },
        phase: options.phase ?? prepared.snapshot.currentPhase,
        signal: options.abortSignal,
      },
    );

    const runAbort = this.ctx.registerRunAbortSignal(
      prepared.snapshot.runId,
      options.abortSignal,
    );
    try {
      return await continueRun(this.ctx, prepared.snapshot, {
        abortSignal: runAbort.signal,
        cwd: prepared.snapshot.cwd,
        sessionId: prepared.snapshot.sessionId,
        task: prepared.snapshot.task,
      });
    } finally {
      runAbort.dispose();
    }
  }

  async cancel(options: WorkflowLookupOptions): Promise<WorkflowCommandResult> {
    const snapshot = await this.ctx.resolveSnapshot(options);
    if (!snapshot) {
      return {
        response: "No expert workflow found.",
      };
    }
    if (isTerminalStatus(snapshot.status)) {
      return {
        response: formatExpertWorkflowStatus(snapshot),
        runId: snapshot.runId,
        snapshot,
        status: snapshot.status,
        traceId: snapshot.traceId,
      };
    }
    const cancelRepair = cancelWorkflowSnapshot(snapshot, {
      timestamp: this.ctx.timestamp(),
    });
    const cancelled = cancelRepair.snapshot;
    await this.ctx.store.writeSnapshot(cancelled, {
      signal: options.abortSignal,
    });
    await this.ctx.appendLifecycleGraphChanges(
      cancelled,
      cancelRepair.nodeChanges,
      options.abortSignal,
    );
    await this.ctx.appendEvent(cancelled.runId, "run_cancelled", {
      message: `${this.ctx.definition.title} cancelled.`,
      payload: lifecyclePayload(cancelRepair),
      signal: options.abortSignal,
    });
    this.ctx.activeRunAbortControllers
      .get(snapshot.runId)
      ?.abort(new Error("Workflow cancelled"));
    return {
      response: formatExpertWorkflowStatus(cancelled),
      runId: cancelled.runId,
      snapshot: cancelled,
      status: cancelled.status,
      traceId: cancelled.traceId,
    };
  }

  async list(options: WorkflowListOptions): Promise<WorkflowRunListItem[]> {
    return await this.ctx.store.listRuns(
      {
        cwd: options.cwd,
        kind: this.ctx.definition.kind,
        limit: options.limit,
      },
      { signal: options.abortSignal },
    );
  }

  async events(options: WorkflowEventsOptions): Promise<WorkflowEvent[]> {
    const events = await this.ctx.store.readEvents(options.runId, {
      signal: options.abortSignal,
    });
    return options.limit === undefined
      ? events
      : events.slice(-Math.max(0, options.limit));
  }
}

export { ExpertWorkflowRuntime as WorkflowRuntime };
