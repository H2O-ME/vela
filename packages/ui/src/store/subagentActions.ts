import type { ServiceAccess } from "@vela/client";
import { describeError } from "../lib/errors.js";
import type { WorkbenchActions, WorkbenchState } from "./workbenchTypes.js";

/**
 * 子智能体动作（从 `workbench.ts` 拆出：那里触到 600 行上限）。
 *
 * 与 `queueActions` 同构：选会话 → 调服务 → 失败进全局错误条。
 * 状态所有权仍在 Host（投影由 `SessionSubagentProjection` 维护，经
 * `state.updated` 推回），这里只表达"停这个执行代次"的意图。
 */

type Get = () => WorkbenchState & WorkbenchActions;
type Set = (partial: Partial<WorkbenchState & WorkbenchActions>) => void;

export function subagentActions(
  set: Set,
  get: Get,
  requireServices: () => ServiceAccess,
) {
  return {
    /**
     * 停止一个后台子智能体（ZCode `stopSubagent` 命令）。
     *
     * `executionId` 原样来自投影 `subagents.running[].stopControl`：它是防
     * "迟到停止停掉恢复后新执行"的唯一凭据。返回 false 表示代次已过期 /
     * 任务已结束——UI 不能把它渲染成"已停止"。
     *
     * 不在这里乐观改投影：终态由 runner settle 后经 `state.updated` 推回，
     * 本地先写会造成"界面已停止、Host 还在跑"的双事实。
     */
    async stopSubagent(taskId: string, executionId: string): Promise<boolean> {
      const sessionId = get().activeSessionId;
      if (!sessionId) return false;
      try {
        const result = await requireServices().agentService.stopSubagent({
          sessionId,
          taskId,
          executionId,
        });
        return result.stopped;
      } catch (error) {
        set({ errorMessage: describeError(error) });
        return false;
      }
    },
  };
}
