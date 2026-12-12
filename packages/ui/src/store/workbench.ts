import { create } from "zustand";
import { emptySessionUsage, modelSelectionSchema } from "@vela/shared";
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
import { pickDefaultModel } from "../lib/providerSelection.js";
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

export const useWorkbench = create<WorkbenchState & WorkbenchActions>(
  (set, get) => ({
    connected: false,
    appInfo: null,

    projects: [],
    sessions: [],
    directoryStatus: "loading",
    displayedApproval: null,
    approvalInbox: null,
    selectedApproval: null,
    providers: [],
    providersLoaded: false,
    preferredModel: null,
    activeProjectId: null,
    activeSessionId: null,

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
    goal: null,
    queueEditing: null,
    revision: 0,
    seq: 0,

    composerDrafts: readComposerDrafts(),
    errorMessage: null,
    loadingSessions: false,
    loadingOlder: false,
    sessionLoading: false,
    sessionLoadError: null,
    draftModel: null,
    draftPermissionMode: null,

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
      const services = requireServices();
      const generation = ++directoryGeneration;
      set({ directoryStatus: "loading" });
      try {
        const projects = await services.projectService.list();
        if (generation !== directoryGeneration) return;
        set({ projects });
        await get().loadSessions();
        if (generation !== directoryGeneration) return;
        const first = projects[0];
        if (!get().activeProjectId && first) await get().selectProject(first.id);
        if (generation === directoryGeneration && get().connected) set({ directoryStatus: "ready" });
      } catch (error) {
        if (generation === directoryGeneration && get().connected) set({ directoryStatus: "error", errorMessage: describeError(error) });
        throw error;
      }
    },

    async loadProviders() {
      const services = requireServices();
      const [providers, preferredRaw] = await Promise.all([
        services.providerService.list(),
        // 首选模型偏好与列表同批加载（Host 持久化，审计 A2）；坏 JSON 按缺席。
        services.providerService.getPreferredModel().catch(() => null),
      ]);
      let preferredModel: import("@vela/shared").ModelSelection | null = null;
      if (preferredRaw) {
        try {
          preferredModel = modelSelectionSchema.parse(JSON.parse(preferredRaw));
        } catch {
          preferredModel = null;
        }
      }
      set({ providers, providersLoaded: true, preferredModel });
    },

    async rememberPreferredModel(model) {
      const services = requireServices();
      set({ preferredModel: model });
      try {
        await services.providerService.setPreferredModel({
          value: model ? JSON.stringify(model) : null,
        });
      } catch {
        // 偏好落盘失败只影响下次冷启动默认值，不打断当前选用动作。
      }
    },

    async saveProvider(input) {
      const services = requireServices();
      try {
        // 保存后的列表更新由 onDynamicProviderChanged 事件推回，不整表重拉。
        const saved = await services.providerService.upsert({
          ...(input.id ? { id: input.id } : {}),
          name: input.name.trim(),
          kind: input.kind,
          baseUrl: input.baseUrl,
          // 缺省表示"保留现有密钥"——UI 从不回传密钥本体。
          ...(input.apiKey !== undefined && input.apiKey.trim().length > 0
            ? { apiKey: input.apiKey.trim() }
            : {}),
          ...(input.models !== undefined ? { models: input.models } : {}),
          ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        });
        return saved;
      } catch (error) {
        set({ errorMessage: describeError(error) });
        throw error;
      }
    },

    async removeProvider(providerId) {
      const services = requireServices();
      try {
        // 删除同样靠事件回推列表。
        await services.providerService.remove({ providerId });
      } catch (error) {
        set({ errorMessage: describeError(error) });
        throw error;
      }
    },

    async addProject(rootPath) {
      const services = requireServices();
      try {
        const project = await services.projectService.add({ rootPath });
        await get().loadProjects();
        await get().selectProject(project.id);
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
      const services = requireServices();
      try {
        await services.projectService.remove({ projectId });
        const projects = await services.projectService.list();
        set({ projects });

        // 项目移出侧栏即丢弃投影，不等 keep-warm。
        for (const session of get().sessions) {
          if (session.projectId === projectId) forgetSession(session.id);
        }

        if (get().activeProjectId === projectId) {
          const previous = get().activeSessionId;
          if (previous) releaseSession(previous);
          set({
            activeProjectId: null,
            activeSessionId: null,
            sessionLoading: false,
            sessionLoadError: null,
            ...emptySessionProjection(),
          });
        }

        // 列表按剩余项目过滤；活跃会话若属被移除项目由 loadSessions 清掉补选。
        await get().loadSessions();
        if (!get().activeSessionId && projects[0])
          await get().selectProject(projects[0].id);
      } catch (error) {
        set({ errorMessage: describeError(error) });
      }
    },

    async selectProject(projectId) {
      // 点当前项目是 no-op（ZCode `ProjectComposerMenu` 对 checked 项不派发导航）：
      // 旧实现会 release + 清投影再补选，界面闪一次 loading、阅读位置也丢了。
      if (projectId === get().activeProjectId && get().activeSessionId !== null)
        return;
      const services = requireServices();
      // 任何一次新的导航意图都要作废在途的 selectSession：
      // 否则切项目后，之前跨项目点任务的慢 open 回来会把选择又改回去。
      const navigation = beginNavigation();
      await services.projectService.open({ projectId });
      if (navigation.aborted) return;
      // 切项目只是换选择，不销毁旧会话：交给 keep-warm，30s 内切回来仍是热的。
      const previous = get().activeSessionId;
      if (previous) releaseSession(previous);
      set({
        activeProjectId: projectId,
        activeSessionId: null,
        selectedApproval: null,
        sessionLoading: false,
        sessionLoadError: null,
        ...emptySessionProjection(),
      });
      // 侧栏已经持有全部会话，切项目时不需要再跑一次 list。
      const candidate = get().sessions.find(
        (session) => session.projectId === projectId,
      );
      if (candidate) await get().selectSession(candidate.id);
    },

    async loadSessions(preferredSessionId) {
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
          // 再从同一项目里补选最近一条。
          forgetSession(active);
          set({
            activeSessionId: null,
            sessionLoading: false,
            sessionLoadError: null,
            ...emptySessionProjection(),
          });
        }

        if (!get().activeSessionId) {
          const projectId = get().activeProjectId;
          // 只补选当前项目的会话：项目选择由 loadProjects / selectProject 决定。
          // createSession 传入 preferredSessionId 时只认这一条；找不到就交给调用方
          // 显式 select，绝不回落到"项目第一条"，否则会先选中旧会话再切走。
          const preferred = preferredSessionId
            ? sessions.find((session) => session.id === preferredSessionId)
            : undefined;
          const candidate =
            preferred ??
            (preferredSessionId
              ? undefined
              : projectId
                ? sessions.find((session) => session.projectId === projectId)
                : undefined);
          if (candidate) await get().selectSession(candidate.id);
        }
      } finally {
        set({ loadingSessions: false });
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

    async startNewTask(projectId) {
      const services = requireServices();
      const targetProjectId = projectId ?? get().activeProjectId;
      if (!targetProjectId) return;
      // 新建任务也是导航：作废在途的任务切换，避免慢请求把草稿页顶掉。
      const navigation = beginNavigation();

      // 对齐 ZCode deferred draft task：新建任务只切到草稿态，首次发送才落会话行。
      // 立即建行会留下 0 行任务——既不是草稿页也没有时间线，侧栏还会多出空任务。
      // 草稿沿用目标项目最近一条任务（跨项目）或当前任务的模型/权限。
      const source =
        targetProjectId === get().activeProjectId
          ? get().sessions.find((entry) => entry.id === get().activeSessionId)
          : [...get().sessions]
              .filter((entry) => entry.projectId === targetProjectId)
              .sort((a, b) => b.updatedAt - a.updatedAt)[0];
      const model = pickDefaultModel(get().providers, get().draftModel, source?.model, get().preferredModel);
      const permissionMode = source
        ? source.permissionMode
        : get().draftPermissionMode;

      if (targetProjectId !== get().activeProjectId) {
        try {
          await services.projectService.open({ projectId: targetProjectId });
        } catch (error) {
          set({ errorMessage: describeError(error) });
          return;
        }
        if (navigation.aborted) return;
      }

      // 进草稿同样只是离开当前会话；keep-warm 让用户在 30s 内回来仍是从前的位置。
      const previous = get().activeSessionId;
      if (previous) releaseSession(previous);
      set({
        activeProjectId: targetProjectId,
        activeSessionId: null,
        selectedApproval: null,
        sessionLoading: false,
        sessionLoadError: null,
        draftModel: model ?? null,
        draftPermissionMode: permissionMode ?? null,
        ...emptySessionProjection(),
      });
    },

    async createSession() {
      const services = requireServices();
      const projectId = get().activeProjectId;
      if (!projectId) return null;
      if (!get().providersLoaded) {
        try {
          await get().loadProviders();
        } catch (error) {
          set({ errorMessage: describeError(error) });
          return null;
        }
        if (get().activeProjectId !== projectId) return null;
      }

      // 新建任务沿用草稿页选择，其次继承当前会话，最后才回落默认 Provider。
      const active = get().sessions.find(
        (entry) => entry.id === get().activeSessionId,
      );
      const model = pickDefaultModel(get().providers, get().draftModel, active?.model, get().preferredModel);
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
        // create 契约没有 permissionMode：非默认档先 patch，保证首帧快照就是所选档。
        if (permissionMode && permissionMode !== session.permissionMode) {
          await services.sessionService.patch({
            sessionId: session.id,
            permissionMode,
          });
        }
        await get().loadSessions(session.id);
        // loadSessions 可能已经补选刚创建的会话；再 select 一次会先退订再重订，
        // 白白重建 emitter。只有补选到别的会话时才显式切换。
        if (get().activeSessionId !== session.id)
          await get().selectSession(session.id);
        set({ draftModel: null, draftPermissionMode: null });

        return session.id;
      } catch (error) {
        set({ errorMessage: describeError(error) });
        return null;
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
        if (!scope) return {};
        const drafts = { ...state.composerDrafts };
        // 对齐 ZCode：空白草稿等同于删除，不持久化一串空格；
        // 按键不直接写盘，走 350ms 防抖合并（关窗/失焦由生命周期 flush 兜底）。
        if (text.trim().length === 0) delete drafts[scope];
        else drafts[scope] = text;
        scheduleComposerDraftsPersist(drafts);
        return { composerDrafts: drafts };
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
