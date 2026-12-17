import type { ServiceAccess } from "@vela/client";
import type { SessionChange } from "@vela/shared";
import { describeError } from "../lib/errors.js";
import { emptySessionProjection } from "./projection.js";
import { applySessionChangeToSessions } from "./sessionList.js";
import { forgetSession, retrySession } from "./sessionDataLayer.js";
import type { WorkbenchActions, WorkbenchState } from "./workbenchTypes.js";

/**
 * 会话列表 / 标记 / 删除动作（从 workbench 拆出，行数上限）。
 *
 * 状态所有权仍在 Host：这里只把服务端变化合并进列表，并处理"归档即离开"、
 * "后台轮次完成标未读"这类本地导航语义。拆出后 workbench 只负责装配。
 */

type Get = () => WorkbenchState & WorkbenchActions;
type Set = (
  partial:
    | Partial<WorkbenchState & WorkbenchActions>
    | ((
        state: WorkbenchState & WorkbenchActions,
      ) => Partial<WorkbenchState & WorkbenchActions>),
) => void;

export function applySessionChangeAction(
  set: Set,
  get: Get,
  requireServices: () => ServiceAccess,
  change: SessionChange,
): void {
  const state = get();
  const previous =
    change.kind === "upserted"
      ? state.sessions.find((session) => session.id === change.session.id)
      : undefined;
  set({ sessions: applySessionChangeToSessions(state.sessions, change) });
  if (
    change.kind !== "upserted" ||
    change.session.id === state.activeSessionId ||
    change.session.archived ||
    change.session.unreadAt !== null ||
    previous === undefined
  ) {
    return;
  }
  const wasRunning =
    previous.phase === "running" || previous.phase === "prewarming";
  const ended =
    change.session.phase === "completedSuccess" ||
    change.session.phase === "completedInterrupted" ||
    change.session.phase === "error";
  if (!wasRunning || !ended) return;
  // 后台轮次跑完 → 未读（ZCode：不在当前任务的输出才需要提示）。
  // 先乐观写蓝点，Host 广播回来的 unreadAt 会以真实时间戳覆盖。
  set((current) => ({
    sessions: current.sessions.map((session) =>
      session.id === change.session.id
        ? { ...session, unreadAt: Date.now() }
        : session,
    ),
  }));
  void requireServices()
    .sessionService.patch({ sessionId: change.session.id, unread: true })
    .catch(() => undefined);
}

export async function retrySessionSubscriptionAction(
  get: Get,
  requireServices: () => ServiceAccess,
): Promise<void> {
  const services = requireServices();
  const sessionId = get().activeSessionId;
  if (!sessionId) return;

  // 对齐 ZCode `SessionSubscriptionErrorPanel` 的 reconnect：重新建立订阅并
  // 让 Host 再投一次全量快照。保留已有投影（含 meta），避免重试期间标题闪回。
  retrySession(services, sessionId);
}

export async function removeSessionAction(
  set: Set,
  get: Get,
  requireServices: () => ServiceAccess,
  sessionId: string,
): Promise<void> {
  const services = requireServices();
  try {
    await services.sessionService.remove({ sessionId });
    // 删除成功即丢弃投影（无论是否活跃）：迟到帧不能把已删会话写回缓存。
    forgetSession(sessionId);
    await get().loadSessions();
  } catch (error) {
    set({ errorMessage: describeError(error) });
  }
}

export async function patchSessionAction(
  set: Set,
  get: Get,
  requireServices: () => ServiceAccess,
  input: Parameters<WorkbenchActions["patchSession"]>[0],
): Promise<void> {
  const services = requireServices();
  try {
    const session = await services.sessionService.patch(input);

    if (input.archived === true) {
      const wasActive = get().activeSessionId === session.id;
      const { activeProjectId } = get();
      // 归档等同离开：无论是否活跃都不留 keep-warm，
      // 避免后台订阅继续持有归档会话、迟到帧又把它写回缓存。
      forgetSession(session.id);
      set((state) => ({
        sessions: state.sessions.filter((entry) => entry.id !== session.id),
        ...(wasActive
          ? {
              activeSessionId: null,
              queueEditing: null,
              sessionLoading: false,
              sessionLoadError: null,
              ...emptySessionProjection(),
            }
          : {}),
      }));
      if (wasActive && activeProjectId) {
        void requireServices().projectService
          .rememberLastSelection({ projectId: activeProjectId, sessionId: null })
          .catch(() => undefined);
      }
      // 归档后侧栏与当前选中都要回到权威列表，避免留下半更新状态。
      if (wasActive) await get().loadSessions();
      return;
    }

    // 用服务端返回的会话整体替换，避免本地拼出一个与库里不一致的对象。
    set((state) => ({
      sessions: state.sessions.map((entry) =>
        entry.id === session.id ? session : entry,
      ),
    }));
  } catch (error) {
    set({ errorMessage: describeError(error) });
  }
}
