import { modelSelectionSchema, type ModelSelection } from "@vela/shared";
import type { ServiceAccess } from "@vela/client";
import { describeError } from "../lib/errors.js";
import { completeModelSelection, isModelAvailable } from "../lib/providerSelection.js";
import type { WorkbenchActions, WorkbenchState } from "./workbenchTypes.js";

/**
 * Provider 相关动作（从 workbench.ts 拆出 —— 单文件超出架构 600 行上限；
 * workbench 只保留组装与状态骨架，Provider 列表/首选模型逻辑归这里）。
 *
 * 首选模型经 Host 持久化（审计 A2）：加载与列表同批拉，记住即落盘，
 * 坏 JSON 按缺席处理；落盘失败不打断选用动作。
 */

export function createProviderActions(
  requireServices: () => ServiceAccess,
  get: () => WorkbenchState & WorkbenchActions,
  set: (patch: Partial<WorkbenchState>) => void,
) {
  let selectionVersion = 0;
  let pending: { sessionId: string; result: Promise<boolean> } | undefined;
  return {
    waitForModelSelection(sessionId: string) {
      return pending?.sessionId === sessionId ? pending.result : Promise.resolve(true);
    },
    async chooseModel(selection: ModelSelection, target?: { sessionId: string | null; projectId: string | null }) {
      const { activeSessionId, activeProjectId, providers } = get();
      if (target && (target.sessionId !== activeSessionId || target.projectId !== activeProjectId)) return false;
      if (!isModelAvailable(providers, selection)) {
        set({ errorMessage: "当前模型不可用，请重新选择模型。" });
        return false;
      }
      const model = completeModelSelection(providers, selection);
      const version = ++selectionVersion;
      if (!activeSessionId) {
        set({ draftModel: model });
        await get().rememberPreferredModel(model);
        return true;
      }
      // 发送等待当时选中的那次写入。之后的切换不能替还在等待的提交改模型。
      const result = requireServices().sessionService.patch({ sessionId: activeSessionId, model }).then((session) => {
        if (version !== selectionVersion || get().activeSessionId !== activeSessionId || get().activeProjectId !== activeProjectId) return false;
        get().applySessionChange({ kind: "upserted", session });
        void get().rememberPreferredModel(model);
        return true;
      }, (error) => {
        if (version === selectionVersion && get().activeSessionId === activeSessionId) set({ errorMessage: describeError(error) });
        return false;
      });
      pending = { sessionId: activeSessionId, result };
      try { return await result; }
      finally { if (pending?.result === result) pending = undefined; }
    },
    async loadProviders() {
      const services = requireServices();
      const currentVersion = selectionVersion;
      const before = get();
      const [providers, preferredRaw] = await Promise.all([
        services.providerService.list(),
        services.providerService.getPreferredModel().catch(() => null),
      ]);
      let preferredModel: ModelSelection | null = null;
      if (preferredRaw) {
        try {
          preferredModel = modelSelectionSchema.parse(JSON.parse(preferredRaw));
        } catch {
          preferredModel = null;
        }
      }
      set({
        providers: before.providers === get().providers ? providers : get().providers,
        providersLoaded: true,
        ...(currentVersion === selectionVersion && before.preferredModel === get().preferredModel ? { preferredModel } : {}),
      });
    },

    async rememberPreferredModel(model: ModelSelection | null) {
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

    async saveProvider(input: Parameters<WorkbenchActions["saveProvider"]>[0]) {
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

    async removeProvider(providerId: string) {
      const services = requireServices();
      try {
        // 删除同样靠事件回推列表。
        await services.providerService.remove({ providerId });
      } catch (error) {
        set({ errorMessage: describeError(error) });
        throw error;
      }
    },
  };
}
