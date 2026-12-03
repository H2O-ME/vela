import { modelSelectionSchema, type ModelSelection, type ProviderView } from "@vela/shared";

const PREFERRED_MODEL_KEY = "vela.preferred-cloud-model";

export function rememberPreferredModel(model: ModelSelection): void {
  try {
    window.localStorage.setItem(PREFERRED_MODEL_KEY, JSON.stringify(model));
  } catch {
    // The draft remains usable when browser storage is unavailable.
  }
}

function readPreferredModel(): ModelSelection | null {
  try {
    const raw = window.localStorage.getItem(PREFERRED_MODEL_KEY);
    return raw ? modelSelectionSchema.parse(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

export function isModelAvailable(providers: readonly ProviderView[], model: ModelSelection): boolean {
  return providers.some((p) => p.id === model.providerId && p.enabled && p.hasApiKey &&
    p.models.some((m) => m.id === model.modelId && m.enabled));
}

/**
 * 草稿页 / 新建任务的默认模型。
 *
 * 草稿显式选择优先，其次是向导里验证并选用的模型、旧任务继承值和首个可用模型。
 * 菜单与实际创建会话都用这套顺序，已停用或已删除的模型不进入新草稿。
 */
export function pickDefaultModel(
  providers: readonly ProviderView[],
  draft?: ModelSelection | null,
  inherited?: ModelSelection | null,
): ModelSelection | null {
  for (const candidate of [draft, readPreferredModel(), inherited]) {
    if (candidate && isModelAvailable(providers, candidate)) return candidate;
  }
  for (const provider of providers) {
    if (!provider.hasApiKey || !provider.enabled) continue;
    const model = provider.models.find((entry) => entry.enabled);
    if (model) return { providerId: provider.id, modelId: model.id };
  }
  return null;
}
