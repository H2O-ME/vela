import { CircleHelp, LoaderCircle } from "lucide-react";
import { t } from "../../i18n/messages.js";
import type { ThoughtOption } from "../../lib/modelThoughtOption.js";
import { ThoughtLevelCycleControl } from "./ThoughtLevelCycleControl.js";

/**
 * 子智能体推理档位字段（照 ZCode `settings/SubagentReasoningField.tsx`）。
 *
 * 四态逐条照搬：
 * - not-applicable（无模型 / 继承 / 模型不可用）与 unsupported（能力目录里
 *   没有档位）不渲染；
 * - unknown：loading 转圈 / unavailable 问号 + "推理档位暂不可用"，两种状态
 *   都不会自行变成 supported，因此不做等待；
 * - supported：渲染 ThoughtLevelCycleControl。
 *
 * Vela 的 provider 视图是本地同步数据（没有远端目录订阅），因此 unknown 态
 * 只在调用方显式传入时出现；四态的形状与判定仍与 ZCode 同形。
 */
export type SubagentReasoningFieldState =
  | { kind: "not-applicable" }
  | { kind: "unknown"; status: "loading" | "unavailable" }
  | { kind: "unsupported" }
  | { kind: "supported"; option: ThoughtOption };

export function SubagentReasoningField({
  disabled,
  labelVisibilityClassName,
  onValueCommit,
  state,
}: {
  disabled: boolean;
  labelVisibilityClassName: string;
  onValueCommit(value: string): void;
  state: SubagentReasoningFieldState;
}) {
  if (state.kind === "not-applicable" || state.kind === "unsupported") {
    return null;
  }

  if (state.kind === "unknown") {
    const loading = state.status === "loading";
    const placeholderLabel = loading
      ? t("common.loading")
      : t("subagentsSettings.reasoningUnavailable");
    return (
      <span
        aria-disabled="true"
        aria-label={placeholderLabel}
        data-subagent-thought-level-loading={loading ? "true" : undefined}
        data-subagent-thought-level-unavailable={loading ? undefined : "true"}
        className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1.5 text-ui-base text-[var(--color-foreground-subtle)]"
      >
        {loading ? (
          <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
        ) : (
          <CircleHelp className="size-4" aria-hidden="true" />
        )}
        <span className={labelVisibilityClassName}>{placeholderLabel}</span>
      </span>
    );
  }

  // ZCode 的 labelVisibilityClassName 只隐藏循环控件的文字标签、不隐藏触发器自身；
  // Vela 的 select 触发器就是文字本身，因此这里不把它传给控件根元素（否则
  // 行内覆盖场景下传 "hidden" 会把整个档位控件隐藏）。
  return (
    <ThoughtLevelCycleControl
      option={state.option}
      disabled={disabled}
      showInvalidCurrentValue
      onChange={onValueCommit}
    />
  );
}
