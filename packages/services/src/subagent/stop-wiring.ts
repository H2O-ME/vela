import type { SubagentStopOptions } from "@vela/shared";
import type { SubagentService } from "./service.js";

/**
 * 子代理停止入口的装配（从 `host.ts` 抽出：那里触到 600 行上限）。
 *
 * 抽出的只有"把 runner 的 stopTask 适配成 RPC 语义"这一件事：
 * ZCode 的 `stopSubagent` 命令带 `{ taskId, executionId }`，执行代次不匹配时
 * 必须安静 no-op —— 迟到的停止不能停掉同一 agentId 恢复后的新执行。
 *
 * `stopTask` 只负责发出 cancel（终态由轮次 settle 收口），因此此刻快照仍是
 * `running`：用这一点区分"真的停到了"与"任务不存在 / 已结束 / 代次过期"，
 * 不做任何猜测性成功回报。
 */
export interface SubagentStopWiring {
  stopSubagent(
    taskId: string,
    executionId: string,
  ): Promise<{ stopped: boolean }>;
}

export function createSubagentStopWiring(
  service: SubagentService,
): SubagentStopWiring {
  return {
    async stopSubagent(taskId, executionId) {
      const options: SubagentStopOptions = {
        expectedExecutionId: executionId,
        initiator: "user",
      };
      const snapshot = await service.stopTask(taskId, options);
      // 三种情况都会走到这里：代次匹配且仍在跑（true）、代次过期（返回原快照、
      // 仍是 running 但没发 cancel）、任务已结束（终态快照）。
      // 只有"存在且 running"才可能真的发出 cancel；代次过期时 stopTask 也是
      // 原样返回 running，但这一点无法从返回值区分——所以这里再校一次代次。
      return { stopped: snapshot?.status === "running" && snapshot.executionId === executionId };
    },
  };
}
