import type { ModelSelection } from "@vela/shared";
import { useVelaStore } from "../store/StoreProvider.js";
import { resolveModelThoughtOption } from "../lib/modelThoughtOption.js";
import { pickDefaultModel } from "../lib/providerSelection.js";
import { ThoughtLevelCycleControl } from "./settings/ThoughtLevelCycleControl.js";

/**
 * composer 工具栏的推理档位控件（照 ZCode `V4ComposerToolbar` 里挂载
 * `ThoughtLevelCycleControl` 的位置：模型按钮左侧）。
 *
 * 判定复用 `resolveModelThoughtOption`，与设置页/子智能体档位控件同源；
 * 模型不支持档位时整枚控件不渲染（ZCode 同行为）。已有会话即时落库，
 * 草稿页记进 draftModel，首次发送建会话时随模型一起带上。
 * 切换模型时 ZCode 会清掉源模型档位——这里由于 `resolveModelThoughtOption`
 * 在当前值不在新模型候选里时强制空串，天然不会把旧档位写回。
 */
export function ComposerThoughtLevelControl() {
  const providers = useVelaStore((state) => state.providers);
  const session = useVelaStore(
    (state) =>
      state.sessions.find((entry) => entry.id === state.activeSessionId) ?? null,
  );
  const patchActiveSession = useVelaStore((state) => state.patchActiveSession);
  const draftModel = useVelaStore((state) => state.draftModel);
  const preferredModel = useVelaStore((state) => state.preferredModel);
  const setDraftModel = useVelaStore((state) => state.setDraftModel);

  const selection: ModelSelection | null =
    session ? session.model : pickDefaultModel(providers, draftModel, null, preferredModel);
  if (!selection) return null;

  const option = resolveModelThoughtOption({
    providers,
    providerId: selection.providerId,
    modelId: selection.modelId,
    currentValue: selection.options?.reasoningLevel,
  });
  if (!option) return null;

  function apply(value: string): void {
    const options: { reasoningLevel?: string } = {
      ...(selection?.options ?? {}),
    };
    if (value) options.reasoningLevel = value;
    else delete options.reasoningLevel;
    const next: ModelSelection = {
      providerId: selection?.providerId ?? "",
      modelId: selection?.modelId ?? "",
      ...(Object.keys(options).length > 0 ? { options } : {}),
    };
    if (session) void patchActiveSession({ model: next });
    else setDraftModel(next);
  }

  return (
    <ThoughtLevelCycleControl
      option={option}
      showInvalidCurrentValue
      onChange={apply}
      className="h-7 max-w-36"
    />
  );
}
