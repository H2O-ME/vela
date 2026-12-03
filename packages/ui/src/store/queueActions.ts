import type { ServiceAccess } from "@vela/client";
import { selectQueueEditing } from "./selectors.js";
import { describeError } from "../lib/errors.js";
import type { WorkbenchActions, WorkbenchState } from "./workbenchTypes.js";

/**
 * 队列动作（ZCode queue 命令段的客户端入口）。
 *
 * 从 workbench 拆出：五个动作同构 —— 选会话 → 调服务 → 失败进全局错误条。
 * 状态所有权在 Host，界面通过指令修改持久队列。
 */

type Get = () => WorkbenchState & WorkbenchActions;
type Set = (partial: Partial<WorkbenchState & WorkbenchActions>) => void;

/** 队列类动作的公共外壳：必须先有活跃会话；失败对用户可见，不用静默 catch。 */
function queueAction(
  get: Get,
  requireServices: () => ServiceAccess,
  run: (services: ServiceAccess, sessionId: string) => Promise<unknown>,
): Promise<void> {
  const sessionId = get().activeSessionId;
  if (!sessionId) return Promise.resolve();
  return run(requireServices(), sessionId)
    .then(() => undefined)
    .catch((error: unknown) => get().setError(describeError(error)));
}

/**
 * 队列编辑态提交（ZCode editQueueItem 的单窗口简化）：发送 = 原地替换该项文本，
 * 不新建 turn、不改变队列位置；提交后清编辑态与草稿。返回 false 表示不在编辑态。
 */
export async function submitQueueEdit(
  set: Set,
  get: Get,
  requireServices: () => ServiceAccess,
  text: string,
): Promise<boolean> {
  const editing = selectQueueEditing(get());
  if (!editing) return false;
  try {
    await requireServices().agentService.editQueued({
      sessionId: editing.sessionId,
      queueItemId: editing.queueItemId,
      text,
    });
    if (get().queueEditing === editing) set({ queueEditing: null });
  } catch (error) {
    set({ errorMessage: describeError(error) });
    return false;
  }
  return true;
}

export function queueActions(
  set: Set,
  get: Get,
  requireServices: () => ServiceAccess,
): Pick<
  WorkbenchActions,
  "removeQueuedItem" | "editQueuedItem" | "reorderQueuedItem" | "sendQueuedNow" |
  "resumeQueue" | "startQueueEdit" | "cancelQueueEdit"
> {
  return {
    startQueueEdit: (queueItemId, text) => {
      const sessionId = get().activeSessionId;
      if (sessionId) set({ queueEditing: { sessionId, queueItemId, text } });
    },
    cancelQueueEdit: () => set({ queueEditing: null }),
    removeQueuedItem: (queueItemId) =>
      queueAction(get, requireServices, (services, sessionId) =>
        services.agentService.removeQueued({ sessionId, queueItemId }),
      ),

    editQueuedItem: (queueItemId, text) =>
      queueAction(get, requireServices, (services, sessionId) =>
        services.agentService.editQueued({ sessionId, queueItemId, text }),
      ),

    reorderQueuedItem: (queueItemId, beforeQueueItemId) =>
      queueAction(get, requireServices, (services, sessionId) =>
        services.agentService.reorderQueued({ sessionId, queueItemId, beforeQueueItemId }),
      ),

    sendQueuedNow: (queueItemId) =>
      queueAction(get, requireServices, (services, sessionId) =>
        services.agentService.sendQueuedNow({ sessionId, queueItemId }),
      ),

    resumeQueue: () =>
      queueAction(get, requireServices, (services, sessionId) =>
        services.agentService.setAutoDrain({ sessionId, autoDrain: true }),
      ),
  };
}
