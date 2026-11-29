import type { WorkflowSchedulerEventLog } from "./events.js";
import type { WorkflowGraphSchedulerDeps } from "./types.js";

/**
 * Collection planner 的运行时依赖口（照 ZCode
 * `core/src/workflow/scheduler/collection-runtime.ts` 逐字移植）。
 */
export interface WorkflowCollectionPlannerRuntime {
  createActivityId: () => string;
  eventLog: WorkflowSchedulerEventLog;
  plannerRunner?: WorkflowGraphSchedulerDeps["plannerRunner"];
  writeArtifact: WorkflowGraphSchedulerDeps["writeArtifact"];
  writeSnapshot: WorkflowGraphSchedulerDeps["writeSnapshot"];
}
