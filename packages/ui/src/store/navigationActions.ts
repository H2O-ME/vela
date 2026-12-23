import type { ServiceAccess } from "@vela/client";
import type { ProjectSelection } from "@vela/shared";
import { t } from "../i18n/messages.js";
import { describeError } from "../lib/errors.js";
import { isModelAvailable, pickDefaultModel } from "../lib/providerSelection.js";
import { emptySessionProjection } from "./projection.js";
import { beginNavigation, selectSessionAction } from "./sessionNavigation.js";
import { forgetSession, releaseSession, waitForSessionSnapshot } from "./sessionDataLayer.js";
import type { WorkbenchActions, WorkbenchState } from "./workbenchTypes.js";

/**
 * 导航动作（从 workbench.ts 拆出 —— 单文件超出架构 600 行上限）。
 *
 * 照 ZCode 的职责分法：切换工作区/新建任务/建会话的导航时序收口在一处，
 * 状态所有权仍是 workbench store，本文件只是动作实现。
 */

type Get = () => WorkbenchState & WorkbenchActions;
type Set = (patch: Partial<WorkbenchState>) => void;

/** 会话是否可进入（非归档、属于目标工作区）；启动恢复与显式选择共用。 */
function isRestorableSession(
  sessions: readonly { id: string; projectId: string; archived: boolean }[],
  sessionId: string | null,
  projectId: string,
): boolean {
  if (!sessionId) return false;
  return sessions.some(
    (session) => session.id === sessionId && session.projectId === projectId && !session.archived,
  );
}

/** Host 落位记录的会话位已失效时，只认工作区、落回该工作区草稿。 */
function selectionWithValidSession(
  selection: ProjectSelection,
  sessions: readonly { id: string; projectId: string; archived: boolean }[],
): ProjectSelection {
  return {
    projectId: selection.projectId,
    sessionId: isRestorableSession(sessions, selection.sessionId, selection.projectId)
      ? selection.sessionId
      : null,
  };
}

export function createNavigationActions(
  requireServices: () => ServiceAccess,
  get: Get,
  set: Set,
) {
  /** 已落位才写回 Host；写失败只影响下次恢复，不打断本次导航（与首选模型同纪律）。 */
  async function rememberSelection(selection: ProjectSelection): Promise<void> {
    try {
      await requireServices().projectService.rememberLastSelection(selection);
    } catch {
      // 偏好落盘失败只影响下次启动恢复，不打断当前选用动作。
    }
  }

  return {
    /**
     * 冷启动恢复上次落位：`loadProjects` 只刷新目录，不再自动选项目或会话。
     * 恢复优先级：Host 落位记录 → 最近打开时间（旧库无落位记录时的兜底）。
     * 落位为草稿时进草稿页；落位会话已失效（删/归档/不属于该项目）时只认
     * 工作区。恢复订阅期间用户已主动导航则放弃，迟到结果不抢选择。
     */
    async restoreInitialSelection() {
      // 只允许消费一次：StrictMode 双挂载/重挂时重复恢复会重复订阅并可能
      // 把用户在恢复期间的新选择顶掉（照 ZCode usePaneSessionPersistence
      // 的 restoredKeys 单次消费纪律）。
      if (get().activeProjectId || get().activeSessionId) return;
      const services = requireServices();
      const navigation = beginNavigation();
      let selection: ProjectSelection | null;
      try {
        selection = await services.projectService.getLastSelection();
      } catch {
        selection = null;
      }
      if (navigation.aborted) return;
      const projects = get().projects;
      if (projects.length === 0) return;
      if (!selection || !projects.some((project) => project.id === selection!.projectId)) {
        const recent = [...projects].sort((a, b) => (b.lastOpenedAt ?? -1) - (a.lastOpenedAt ?? -1))[0];
        if (!recent) return;
        selection = { projectId: recent.id, sessionId: null };
      }
      selection = selectionWithValidSession(selection, get().sessions);
      if (selection.sessionId !== null) {
        const result = await selectSessionAction(requireServices, get, set, selection.sessionId, undefined, navigation);
        // 冷启动恢复等首帧快照落位后再放行工作台：否则会先挂一个「新任务」空壳
        // （无标题、空时间线），等快照到达才填充，用户看到页面闪一下并跳到底部。
        if (result === "selected") await waitForSessionSnapshot(selection.sessionId, navigation);
        return;
      }
      // 草稿落位：打开工作区目录并落草稿，不触发历史会话恢复。
      await get().startNewTask(selection.projectId);
    },

    async selectProject(projectId: string) {
      // 工作区入口点（ComposerWorkspaceHeader 与侧栏项目新建共用）：只进该
      // 工作区的草稿，不再按桶内记忆或最近会话自动跳历史任务；重复选择当前
      // 工作区是 no-op（ZCode ProjectComposerMenu 对 checked 项不派发导航）。
      if (projectId === get().activeProjectId) return;
      await get().startNewTask(projectId);
    },

    async loadSessions() {
      // 纯目录刷新，不替草稿态补选历史会话。
      const services = requireServices();
      set({ loadingSessions: true });
      try {
        const projectIds = new Set(get().projects.map((project) => project.id));
        const all = await services.sessionService.list({});
        // 项目被软删除后会话仍在库里；侧栏只展示现存项目，避免孤儿行。
        const sessions = all.filter((session) =>
          projectIds.has(session.projectId),
        );
        set({ sessions });

        const active = get().activeSessionId;
        if (active && !sessions.some((session) => session.id === active)) {
          // 当前会话被删除或归档：立即丢弃它的投影与订阅（不留 keep-warm），
          // 回本项目草稿，不自动跳下一历史任务；桶位同步清掉，避免以后
          // 误把已失效会话当成本项目的当前会话。
          forgetSession(active);
          const ownerProjectId = get().sessions.find((session) => session.id === active)?.projectId
            ?? get().activeProjectId;
          set({
            activeSessionId: null,
            sessionLoading: false,
            sessionLoadError: null,
            queueEditing: null,
            ...(ownerProjectId
              ? {
                  activeSessionByProject: {
                    ...get().activeSessionByProject,
                    [ownerProjectId]: null,
                  },
                }
              : {}),
            ...emptySessionProjection(),
          });
          const activeProjectId = get().activeProjectId;
          if (activeProjectId) {
            await rememberSelection({
              projectId: activeProjectId,
              sessionId: null,
            }).catch(() => undefined);
          }
        }
      } finally {
        set({ loadingSessions: false });
      }
    },

    async startNewTask(projectId?: string) {
      const services = requireServices();
      const targetProjectId = projectId ?? get().activeProjectId;
      if (!targetProjectId) return;
      // 新建任务也是导航：作废在途的任务切换，避免慢请求把草稿页顶掉；
      // 同时广播回对话——市场主视图开着时点新建，必须先让出对话列。
      const navigation = beginNavigation();
      set({ chatFocusRequestVersion: get().chatFocusRequestVersion + 1 });

      // 对齐 ZCode deferred draft task：新建任务只切到草稿态，首次发送才落会话行。
      // 立即建行会留下 0 行任务——既不是草稿页也没有时间线，侧栏还会多出空任务。
      // 草稿只在同工作区继承当前任务配置（同项目点新建）；跨工作区只认首选
      // 模型与全局偏好，不把原项目任务的模型/权限带过工作区边界。
      const sameProject = targetProjectId === get().activeProjectId;
      const source = sameProject
        ? get().sessions.find((entry) => entry.id === get().activeSessionId)
        : undefined;
      const model = pickDefaultModel(get().providers, get().draftModel, source?.model, get().preferredModel);
      const permissionMode = sameProject
        ? (source ? source.permissionMode : get().draftPermissionMode)
        : null;

      try {
        await services.projectService.open({ projectId: targetProjectId });
      } catch (error) {
        set({ errorMessage: describeError(error) });
        return;
      }
      if (navigation.aborted) return;

      // 进草稿同样只是离开当前会话；keep-warm 让用户在 30s 内回来仍是从前的位置。
      // 清当前桶 activeTaskId（ZCode startDraft 同语义）：新建即回草稿，
      // 切项目回来不应自动跳回旧任务；草稿态重复新建也不例外（幂等）。
      const previous = get().activeSessionId;
      if (previous) releaseSession(previous);
      set({
        activeProjectId: targetProjectId,
        activeSessionId: null,
        queueEditing: null,
        activeSessionByProject: {
          ...get().activeSessionByProject,
          [targetProjectId]: null,
        },
        selectedApproval: null,
        sessionLoading: false,
        sessionLoadError: null,
        draftModel: model ?? null,
        draftPermissionMode: permissionMode ?? null,
        draftFocusVersion: get().draftFocusVersion + 1,
        sidePaneCollapseRequestVersion: get().sidePaneCollapseRequestVersion + 1,
        ...emptySessionProjection(),
      });
      await rememberSelection({ projectId: targetProjectId, sessionId: null });
    },

    async createSession() {
      // 首发晋升：建行 + 显式落位到刚创建的会话。导航代次覆盖整个建行期间，
      // 用户在建行慢响应期间切了工作区/新建草稿时，迟到回执必须丢弃，
      // 不能把人从新位置拉回（sendActions 也用 activeSessionId 对照回执）。
      const services = requireServices();
      const projectId = get().activeProjectId;
      if (!projectId) return null;
      const navigation = beginNavigation();
      if (!get().providersLoaded) {
        try {
          await get().loadProviders();
        } catch (error) {
          set({ errorMessage: describeError(error) });
          return null;
        }
        if (navigation.aborted || get().activeProjectId !== projectId) return null;
      }

      // 新建任务沿用草稿页选择，其次继承当前会话，最后才回落默认 Provider。
      const active = get().sessions.find(
        (entry) => entry.id === get().activeSessionId,
      );
      const draft = get().draftModel;
      if (draft && !isModelAvailable(get().providers, draft)) {
        set({ errorMessage: "当前模型不可用，请重新选择模型。" });
        return null;
      }
      const model = pickDefaultModel(get().providers, draft, active?.model, get().preferredModel);
      const permissionMode =
        get().draftPermissionMode ?? active?.permissionMode ?? null;

      if (!model) {
        const hasKey = get().providers.some((entry) => entry.hasApiKey && entry.enabled);
        set({ errorMessage: t(hasKey ? "vela.providerNoModels" : "vela.providerNoApiKey") });
        return null;
      }
      try {
        const session = await services.sessionService.create({
          projectId,
          model,
        });
        if (navigation.aborted) return null;
        // create 契约没有 permissionMode：非默认档先 patch，保证首帧快照就是所选档。
        if (permissionMode && permissionMode !== session.permissionMode) {
          await services.sessionService.patch({
            sessionId: session.id,
            permissionMode,
          });
        }
        if (navigation.aborted) return null;
        await get().loadSessions();
        if (navigation.aborted || get().activeProjectId !== projectId ||
            !isRestorableSession(get().sessions, session.id, projectId)) return null;
        const result = await selectSessionAction(requireServices, get, set, session.id, undefined, navigation);
        if (navigation.aborted || result !== "selected") return null;
        set({ draftModel: null, draftPermissionMode: null });

        return session.id;
      } catch (error) {
        set({ errorMessage: describeError(error) });
        return null;
      }
    },
  };
}
