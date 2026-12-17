import { effectiveModel, type ProviderView } from "@vela/shared";

/**
 * 照 ZCode `packages/ui/src/lib/modelThoughtOption.ts`：从模型能力目录读思考档位。
 *
 * 映射关系：ZCode 的 view 是 `ModelSelectionView.providers[].models[].config
 * .optionSpecs.reasoningLevel.values`；Vela 的 `ProviderView.models[].thoughtLevels`
 * 是同一份事实的扁平字段（单机没有 Registry 服务，provider 配置本身携带能力）。
 * 判定逻辑与 ZCode 逐条一致：缺席或空数组 → null（不支持），当前值不在列表里
 * 时强制空串（不自动补默认档）。
 */
export interface ThoughtOption {
  type: "select";
  currentValue: string;
  options: Array<{ value: string; name: string }>;
}

/** 照 ZCode `isSubagentThoughtLevelAvailable`：校验持久化档位是否被当前模型支持。 */
export function isSubagentThoughtLevelAvailable(
  state:
    | { kind: "not-applicable" }
    | { kind: "unknown"; status: "loading" | "unavailable" }
    | { kind: "unsupported" }
    | { kind: "supported"; option: ThoughtOption },
  thoughtLevel: string | undefined,
): boolean {
  const normalized = thoughtLevel?.trim();
  if (!normalized) return true;
  if (state.kind === "unknown" || state.kind === "not-applicable") return true;
  if (state.kind === "unsupported") return false;
  return Boolean(
    state.option.type === "select" &&
      state.option.options?.some((entry) => entry.value === normalized),
  );
}

export function resolveModelThoughtOption(params: {
  providers: readonly ProviderView[];
  providerId: string;
  modelId: string;
  currentValue?: string;
  formatLevelName?: (level: string) => string;
}): ThoughtOption | null {
  const provider = params.providers.find(
    (candidate) => candidate.id === params.providerId,
  );
  const model = provider?.models.find(
    (candidate) => candidate.id === params.modelId,
  );
  const values = model && effectiveModel(model).thoughtLevels;
  if (!values || values.length === 0) return null;

  return {
    type: "select",
    currentValue:
      params.currentValue && values.includes(params.currentValue)
        ? params.currentValue
        : "",
    options: values.map((level) => ({
      value: level,
      name: params.formatLevelName?.(level) ?? level,
    })),
  };
}
