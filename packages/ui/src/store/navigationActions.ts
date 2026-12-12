import type { ServiceAccess } from "@vela/client";
import { t } from "../i18n/messages.js";
import { describeError } from "../lib/errors.js";
import { pickDefaultModel } from "../lib/providerSelection.js";
import { emptySessionProjection } from "./projection.js";
import { beginNavigation } from "./sessionNavigation.js";
import { forgetSession, releaseSession } from "./sessionDataLayer.js";
import type { WorkbenchActions, WorkbenchState } from "./workbenchTypes.js";

/**
 * 导航动作（从 workbench.ts 拆出 —— 单文件超出架构 600 行上限）。
 *
 * 照 ZCode 的职责分法：切换工作区/新建任务/建会话的导航时序收口在一处，
 * 状态所有权仍是 workbench store，本文件只是动作实现。
 */

type Get = () => WorkbenchState & WorkbenchActions;
type Set = (patch: Partial<WorkbenchState>) => void;

export function createNavigationActions(
  requireServices: () => ServiceAccess,
  get: Get,
  set: Set,
) {
  return {
    async selectProject(projectId: string) {
      // 点当前项目是 no-op（ZCode `ProjectComposerMenu` 对 checked 项不派发导航）：
      // 旧实现会 release + 清投影再补选，界面闪一次 loading、阅读位置也丢了。
      // 草稿态（activeSessionId=null）点当前项目也要 no-op：ZCode 切项目只换 workspace
      // 桶并恢复桶内 activeTaskId，当前桶的草稿不该被「切到自己」冲掉。
      if (projectId === get().activeProjectId) return;
      const services = requireServices();
      // 任何一次新的导航意图都要作废在途的 selectSession：
      // 否则切项目后，之前跨项目点任务的慢 open 回来会把选择又改回去。
      const navigation = beginNavigation();
      await services.projectService.open({ projectId });
      if (navigation.aborted) return;
      // 切项目一步到位（照 ZCode workspace 分桶 + 桶内 activeTaskId）：
      // 先定目标会话（桶内记住的优先，其次新近），直接 selectSession 落位；
      // 不先清投影落草稿页再补选——那会露一帧草稿欢迎页 + composer 居中跳变，
      // 是用户感知的「切项目慢一拍还闪一下」。目标项目无会话才落草稿态。
      const rememberedSessionId = get().activeSessionByProject[projectId];
      const candidate = rememberedSessionId
        ? get().sessions.find(
            (session) =>
              session.id === rememberedSessionId &&
              session.projectId === projectId,
          )
        : [...get().sessions]
            .filter((session) => session.projectId === projectId)
            .sort((a, b) => b.updatedAt - a.updatedAt)[0];
      if (candidate) {
        await get().selectSession(candidate.id);
        return;
      }
      // 目标项目没有任何会话：落草稿态（与新建任务同形态，不闪选中旧会话再切）。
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
    },

    async loadSessions(preferredSessionId?: string) {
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

    async startNewTask(projectId?: string) {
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
      // 清当前桶 activeTaskId（ZCode startDraft 同语义）：新建即回草稿，
      // 切项目回来不应自动跳回旧任务；草稿态重复新建也不例外（幂等）。
      const previous = get().activeSessionId;
      if (previous) releaseSession(previous);
      set({
        activeProjectId: targetProjectId,
        activeSessionId: null,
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
  };
}
