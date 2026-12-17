import { effectiveModel, type ModelSelection, type ProviderView } from "@vela/shared";
import { resolveModelThoughtOption } from "./modelThoughtOption.js";
import { getThoughtLevelLabel } from "./thoughtLevelOptions.js";

/** 菜单、触发器和快捷键共用。已有任务沿用提交时的值，明确失效的草稿不能静默回退。 */
export function resolveComposerModel(
  providers: readonly ProviderView[],
  session: { model: ModelSelection | null } | null | undefined,
  draft?: ModelSelection | null,
  preferred?: ModelSelection | null,
) {
  const selection = session ? session.model : draft && !isModelAvailable(providers, draft)
    ? draft : pickDefaultModel(providers, draft, null, preferred);
  const available = !!selection && isModelAvailable(providers, selection);
  const thought = available ? resolveModelThoughtOption({
    providers, providerId: selection.providerId, modelId: selection.modelId,
    currentValue: selection.options?.reasoningLevel, formatLevelName: getThoughtLevelLabel,
  }) : null;
  // 单档是模型能力，不为显示补写旧会话的请求参数。多档缺值时标明使用供应商默认值。
  const entry = thought?.options.length === 1 ? thought.options[0]
    : thought?.options.find((option) => option.value === thought.currentValue);
  const thoughtLabel = thought ? entry?.name ?? (selection?.options?.reasoningLevel ? "档位不可用" : "默认") : null;
  return { selection, available, thought, thoughtLabel };
}

export function isModelAvailable(providers: readonly ProviderView[], model: ModelSelection): boolean {
  return providers.some((p) => p.id === model.providerId && p.enabled && p.hasApiKey &&
    p.models.some((m) => m.id === model.modelId && m.enabled));
}

/**
 * 主动选模型时的档位补全（照 ZCode `completeNewModelSelection`）：取
 * `optionSpecs.reasoningLevel.values.at(-1)`，即目录声明顺序的**最高档**。
 * ZCode 在用户点选模型时静默补上档位，否则后续执行入口会因
 * `selection.options.reasoningLevel` 缺失而拒绝切换（"switchFailed"）。
 * 模型没有声明档位时保持原样——不猜一个不存在的档位。
 */
export function completeModelSelection(
  providers: readonly ProviderView[],
  selection: ModelSelection,
): ModelSelection {
  const model = providers
    .find((provider) => provider.id === selection.providerId)
    ?.models.find((candidate) => candidate.id === selection.modelId);
  const values = model && effectiveModel(model).thoughtLevels;
  const top = values?.at(-1);
  // 用户已经选了合法档位就尊重它；只有缺失/失效时才补最高档
  // （ZCode `normalizeModelSelection` 在档位失效时也清空后等待补全）。
  if (selection.options?.reasoningLevel && values?.includes(selection.options.reasoningLevel)) {
    return selection;
  }
  if (!top) return selection.options?.reasoningLevel && values
    ? { providerId: selection.providerId, modelId: selection.modelId } : selection;
  return {
    providerId: selection.providerId,
    modelId: selection.modelId,
    options: { ...selection.options, reasoningLevel: top },
  };
}

/**
 * 草稿页 / 新建任务的默认模型。
 *
 * 草稿显式选择优先，其次是向导里验证并选用的模型、旧任务继承值和首个可用模型。
 * 菜单与实际创建会话都用这套顺序，已停用或已删除的模型不进入新草稿。
 *
 * 兜底选出的模型同样补最高档（`completeModelSelection`）：新会话的首帧
 * 状态必须带合法档位，否则子智能体设置页与 composer 档位控件读到空值，
 * ZCode 也会在创建草稿时完成档位（`completeNewModelSelection`）。
 */
export function pickDefaultModel(
  providers: readonly ProviderView[],
  draft?: ModelSelection | null,
  inherited?: ModelSelection | null,
  preferred?: ModelSelection | null,
): ModelSelection | null {
  for (const candidate of [draft, preferred, inherited]) {
    if (candidate && isModelAvailable(providers, candidate)) {
      return completeModelSelection(providers, candidate);
    }
  }
  for (const provider of providers) {
    if (!provider.hasApiKey || !provider.enabled) continue;
    const model = provider.models.find((entry) => entry.enabled);
    if (!model) continue;
    return completeModelSelection(providers, {
      providerId: provider.id,
      modelId: model.id,
    });
  }
  return null;
}
