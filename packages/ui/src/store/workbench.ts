import { create } from "zustand";
import { emptySessionUsage } from "@vela/shared";
import type { ServiceAccess } from "@vela/client";
import type { WorkbenchActions, WorkbenchState } from "./workbenchTypes.js";
import { t } from "../i18n/messages.js";
import {
  composerScopeKey,
  installComposerDraftLifecycleFlush,
  readComposerDrafts,
  scheduleComposerDraftsPersist,
} from "../lib/composerDrafts.js";
import { describeError } from "../lib/errors.js";
import {
  EMPTY_CONTROL,
  EMPTY_INPUT_ROUTING,
  EMPTY_META,
  EMPTY_QUEUE,
  EMPTY_SUBAGENTS,
  emptySessionProjection,
} from "./projection.js";
import {
  applyProjectChangeToProjects,
  applyProviderChangeToProviders,
} from "./listChanges.js";
import { queueActions } from "./queueActions.js";
import { sendMessageAction } from "./sendActions.js";
import { beginNavigation, selectSessionAction } from "./sessionNavigation.js";
import { subagentActions } from "./subagentActions.js";
import { createProviderActions } from "./providerActions.js";
import { createNavigationActions } from "./navigationActions.js";
import {
  applySessionChangeAction,
  patchSessionAction,
  removeSessionAction,
  retrySessionSubscriptionAction,
} from "./sessionActions.js";
import {
  attachSessionDataLayer,
  disposeSessionDataLayer,
  forgetSession,
  loadOlderSession,
  releaseSession,
} from "./sessionDataLayer.js";

export {
  applyDelta,
  EMPTY_CONTROL,
  type ProjectionState,
} from "./projection.js";

/**
 * 工作台 store：连接 / 项目 / 会话 / composer 草稿的动作实现。
 * 状态与动作契约见 `workbenchTypes.ts`（对齐 ZCode 把 storeTypes 与实现分开）。
 */

export type {
  AppInfo,
  WorkbenchActions,
  WorkbenchState,
} from "./workbenchTypes.js";

/**
 * 服务访问器：由 StoreProvider 注入一次（ZCode 经 props 注入依赖同理）。
 * 不用模块级单例：测试无法注入替身，HMR 下的旧实例也无法判定。
 */
let directoryGeneration = 0;
let serviceAccess: ServiceAccess | null = null;

export function setServiceAccess(access: ServiceAccess | null): void {
  serviceAccess = access;
}

function requireServices(): ServiceAccess {
  if (!serviceAccess) throw new Error("Vela services are not initialized");
  return serviceAccess;
}

/** 按已落位的时间取最近打开的工作区（移除当前工作区时的回退用）。 */
function pickRecentProject(projects: readonly { id: string; lastOpenedAt: number | null }[]) {
  let best: { id: string; lastOpenedAt: number | null } | null = null;
  for (const project of projects) {
    if (!best || (project.lastOpenedAt ?? -1) > (best.lastOpenedAt ?? -1)) best = project;
  }
  return best;
}

export const useWorkbench = create<WorkbenchState & WorkbenchActions>(
  (set, get) => ({
    connected: false,
    appInfo: null,

    projects: [],
    sessions: [],
    directoryStatus: "loading",
    initialRestoreComplete: false,
    displayedApproval: null,
    approvalInbox: null,
    selectedApproval: null,
    providers: [],
    providersLoaded: false,
    preferredModel: null,
    activeProjectId: null,
    activeSessionId: null,
    activeSessionByProject: {},

    rows: [],
    totalCount: 0,
    firstRowId: null,
    logEpoch: "",

    control: EMPTY_CONTROL,
    meta: EMPTY_META,
    usage: emptySessionUsage(),
    pendingInteractions: [],
    inputRouting: EMPTY_INPUT_ROUTING,
    queue: EMPTY_QUEUE,
    todos: [],
    subagents: EMPTY_SUBAGENTS,
    backgroundWorks: [],
    goal: null,
    queueEditing: null,
    revision: 0,
    seq: 0,

    composerDrafts: readComposerDrafts(),
    submittingDraftScope: null,
    errorMessage: null,
    loadingSessions: false,
    loadingOlder: false,
    sessionLoading: false,
    sessionLoadError: null,
    draftModel: null,
    draftPermissionMode: null,
    draftFocusVersion: 0,
    sidePaneCollapseRequestVersion: 0,
    chatFocusRequestVersion: 0,
    highlightedSession: null,

    requestChatFocus: () =>
      set((state) => ({
        chatFocusRequestVersion: state.chatFocusRequestVersion + 1,
      })),

    highlightSession: (sessionId) =>
      set((state) => ({
        highlightedSession: {
          sessionId,
          nonce: (state.highlightedSession?.nonce ?? 0) + 1,
        },
      })),

    setConnected: (connected) => set({ connected }),

    peerDisconnected() {
      // Host 只接受一次 attach（已知限制），断线后无法自动重连：亮断线徽标、
      // 活跃会话换断线面板，并全部退订防止迟到帧写进死连接。
      ++directoryGeneration;
      beginNavigation();
      disposeSessionDataLayer();
      set((state) => ({
        connected: false,
        approvalInbox: null, selectedApproval: null, directoryStatus: "loading", displayedApproval: null,
        // 断线后无法继续冷启动恢复，放行工作台以展示断线状态而不是一直空白。
        initialRestoreComplete: true,
        sessionLoading: false,
        sessionLoadError: state.activeSessionId
          ? t("vela.hostDisconnected")
          : null,
      }));
    },

    async loadAppInfo() {
      const services = requireServices();
      set({ appInfo: await services.appService.info() });
    },

    async loadProjects() {
      // 目录刷新只更新项目与会话列表，不做任何选择：启动恢复由
      // restoreInitialSelection 单独承担。以前这里在 activeProjectId 为空时
      // 自动选 projects[0]，且 loadSessions 会把草稿态补选成第一条历史会话，
      // 结果无论用户上次停在哪个项目/草稿都先跳到第一项目再跳到历史会话。
      // 审批重试、取消归档等调用 loadProjects 只为刷新目录，不应抢走当前草稿。
      const services = requireServices();
      const generation = ++directoryGeneration;
      set({ directoryStatus: "loading" });
      try {
        const projects = await services.projectService.list();
        if (generation !== directoryGeneration) return;
        set({ projects });
        const activeProjectId = get().activeProjectId;
        if (activeProjectId && !projects.some((project) => project.id === activeProjectId)) {
          // 当前项目已不在目录里（被移除）：清成无项目，由 removeProject 等
          // 调用方决定回退到哪个剩余项目；这里不替用户选新项目。
          const previous = get().activeSessionId;
          if (previous) releaseSession(previous);
          set({
            activeProjectId: null, activeSessionId: null, sessionLoading: false,
            sessionLoadError: null, ...emptySessionProjection(),
          });
        }
        await get().loadSessions();
        if (generation !== directoryGeneration) return;
        if (generation === directoryGeneration && get().connected) set({ directoryStatus: "ready" });
      } catch (error) {
        if (generation === directoryGeneration && get().connected) set({ directoryStatus: "error", errorMessage: describeError(error) });
        throw error;
      }
    },

    // Provider 动作在 providerActions.ts（单文件行数上限）。
    ...createProviderActions(requireServices, get, set),

    async addProject(rootPath) {
      // 添加目录成功后进该目录的草稿页（startNewTask），不再经 selectProject
      // 去恢复历史会话——刚打开的目录第一眼应是草稿，不是它的旧任务。
      const services = requireServices();
      try {
        const project = await services.projectService.add({ rootPath });
        await get().loadProjects();
        await get().startNewTask(project.id);
      } catch (error) {
        set({ errorMessage: describeError(error) });
      }
    },

    async updateProject(input) {
      const services = requireServices();
      try {
        // 置顶/改名后的列表由 onDynamicProjectChanged 事件回推，不本地猜最终值。
        await services.projectService.update(input);
      } catch (error) {
        set({ errorMessage: describeError(error) });
      }
    },

    async removeProject(projectId) {
      // 只有移除的就是当前工作区时才回退（按剩余项目打开时间取最近一条进草稿）；
      // 移除其他项目仅更新目录，不触发任何选择切换。
      const services = requireServices();
      try {
        const wasActive = get().activeProjectId === projectId;
        await services.projectService.remove({ projectId });
        const projects = await services.projectService.list();
        set({ projects });

        // 项目移出侧栏即丢弃投影，不等 keep-warm。
        for (const session of get().sessions) {
          if (session.projectId === projectId) forgetSession(session.id);
        }

        if (wasActive) {
          const previous = get().activeSessionId;
          if (previous) releaseSession(previous);
          set({
            activeProjectId: null,
            activeSessionId: null,
            sessionLoading: false,
            sessionLoadError: null,
            selectedApproval: null,
            ...emptySessionProjection(),
          });
          await get().loadSessions();
          const fallback = pickRecentProject(projects);
          if (fallback) await get().startNewTask(fallback.id);
        } else {
          await get().loadSessions();
        }
      } catch (error) {
        set({ errorMessage: describeError(error) });
      }
    },

    applySessionChange: (change) =>
      applySessionChangeAction(set, get, requireServices, change),

    applyProjectChange: (change) =>
      set((state) => ({
        projects: applyProjectChangeToProjects(state.projects, change),
      })),

    applyProviderChange: (change) =>
      set((state) => ({
        providers: applyProviderChangeToProviders(state.providers, change),
      })),

    // 导航动作（切项目/列表/新建任务/建会话）在 navigationActions.ts。
    ...createNavigationActions(requireServices, get, set),

    async goalSession(action) {
      const sessionId = get().activeSessionId;
      if (!sessionId) return;
      try {
        // 状态由 Host 经 frames 广播 goal 键回写，这里不做乐观更新。
        await requireServices().agentService.goal({ sessionId, action });
      } catch (error) {
        set({ errorMessage: describeError(error) });
      }
    },

    async compactSession() {
      const sessionId = get().activeSessionId;
      if (!sessionId) return false;
      try {
        const result = await requireServices().agentService.compact({
          sessionId,
        });
        return result.compacted;
      } catch (error) {
        set({ errorMessage: describeError(error) });
        return false;
      }
    },

    async selectSession(sessionId) {
      await selectSessionAction(requireServices, get, set, sessionId);
    },
    retrySessionSubscription: () =>
      retrySessionSubscriptionAction(get, requireServices),
    selectApproval: (sessionId, interactionId, activationId) =>
      selectSessionAction(requireServices, get, set, sessionId, { sessionId, interactionId, activationId }),

    removeSession: (sessionId) =>
      removeSessionAction(set, get, requireServices, sessionId),

    patchSession: (input) =>
      patchSessionAction(set, get, requireServices, input),

    async patchActiveSession(patch) {
      const services = requireServices();
      const sessionId = get().activeSessionId;
      if (!sessionId) return;
      try {
        const session = await services.sessionService.patch({
          sessionId,
          ...patch,
        });
        // 用服务端返回的会话整体替换，避免本地拼出一个与库里不一致的对象。
        set((state) => ({
          sessions: state.sessions.map((entry) =>
            entry.id === sessionId ? session : entry,
          ),
        }));
      } catch (error) {
        set({ errorMessage: describeError(error) });
      }
    },

    // 发送链路拆到 sendActions.ts（workbench 600 行上限）；动作形状不变。
    sendMessage: (text, options) =>
      sendMessageAction(set, get, requireServices, text, options),

    async cancelRun() {
      const services = requireServices();
      const sessionId = get().activeSessionId;
      if (!sessionId) return;
      await services.agentService.cancel({ sessionId }).catch(() => undefined);
    },

    // 子智能体动作（停止）在 subagentActions.ts。
    ...subagentActions(set, get, requireServices),

    async loadOlder() {
      const sessionId = get().activeSessionId;
      if (!sessionId) return;
      // 单飞 / epoch / 游标校验在会话数据层（ZCode loadOlder 的宿主化改写）。
      loadOlderSession(requireServices(), sessionId);
    },

    // 队列动作（删除 / 编辑 / 重排 / 立即发送 / 继续）在 queueActions.ts。
    ...queueActions(set, get, requireServices),

    async respondPermission(input) {
      const services = requireServices();
      const sessionId = get().activeSessionId;
      if (!sessionId) return;

      await services.agentService
        .respondPermission({
          sessionId,
          interactionId: input.interactionId,
          decision: input.decision,
          optionId: input.optionId,
          ...(input.sessionPermissionUpdates
            ? { sessionPermissionUpdates: input.sessionPermissionUpdates }
            : {}),
        })
        .catch((error: unknown) => set({ errorMessage: describeError(error) }));
    },

    setComposerText: (text) =>
      set((state) => {
        if (state.queueEditing && state.queueEditing.sessionId === state.activeSessionId) {
          return { queueEditing: { ...state.queueEditing, text } };
        }
        const scope = composerScopeKey(state);
        if (!scope) return state;
        const claimed = state.submittingDraftScope === scope;
        if (!claimed && (state.composerDrafts[scope] ?? "") === text) return state;
        const drafts = { ...state.composerDrafts };
        // 编辑期间保留缩进、空格与换行，避免受控输入回退光标。落盘时过滤纯空白。
        if (text.length === 0) delete drafts[scope];
        else drafts[scope] = text;
        scheduleComposerDraftsPersist(drafts);
        return { composerDrafts: drafts, ...(claimed ? { submittingDraftScope: null } : {}) };
      }),
    setDraftModel: (draftModel) => set({ draftModel }),
    setDraftPermissionMode: (draftPermissionMode) =>
      set({ draftPermissionMode }),
    clearError: () => set({ errorMessage: null }),
    setError: (message) => set({ errorMessage: message }),

    disposeSubscription() {
      // 窗口卸载：与 ZCode `SessionDataLayer.dispose` 一致，全部退订；
      // 普通切会话走 releaseSession 的 keep-warm，不经过这里。
      ++directoryGeneration;
      beginNavigation();
      disposeSessionDataLayer();
    },
  }),
);

attachSessionDataLayer(useWorkbench);
// 草稿落盘的最后保险：关窗/刷新（pagehide）与切走窗口（blur）前，
// 把防抖窗口内尚未落盘的草稿立即写下（ZCode ConversationComposer 同款）。
const uninstallComposerDraftFlush = installComposerDraftLifecycleFlush();
