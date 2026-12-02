/**
 * 推理档位 → 请求 body 字段（照 ZCode `config/provider/zcode-builtin.json` 的
 * api 通配 `reasoningLevel.map` 规则逐条移植）。
 *
 * 修复原因：Vela 之前没有把 `ModelSelection.options.reasoningLevel` 接进请求，
 * 档位在 UI 选了、也持久化了，但模型请求不带任何推理字段，等于没生效。
 * 修复依据：ZCode 在 fetch 层用 CEL 编译的 map 改写 JSON body（
 * `apps/zcode-cli/packages/adapters/src/model/model-option-map-fetch.ts`），
 * 默认规则在 `zcode-builtin.json` 的 `apiTypeMatch` 通配项。Vela 没有 CEL
 * 编译器，直接把那三条默认规则用纯函数表达，字段与 ZCode 一致：
 *
 * - openai-chat-completions：thinking.type / enable_thinking / reasoning_effort /
 *   reasoning.effort 四个字段同时写（不同兼容端点认不同字段）；
 * - openai-responses：只写 reasoning.effort；
 * - anthropic-messages：disabled → thinking.disabled，其余 → thinking.adaptive
 *   并带 output_config.effort。
 *
 * "disabled"/"none"/"enabled" 是 ZCode 词表里的别名，与档位列表里的具体值
 * （low/medium/high/xhigh 等）同样处理；档位缺席时不注入任何字段（ZCode 的
 * `{}` 空 map 语义）。
 */

export type ReasoningApiKind =
  | "openai-chat-completions"
  | "openai-responses"
  | "anthropic-messages";

/** 按 provider kind 选 ZCode 的 apiType 通配规则（Vela 的 kind 只有两类）。 */
export function toReasoningApiKind(kind: string): ReasoningApiKind {
  return kind === "anthropic" ? "anthropic-messages" : "openai-chat-completions";
}

function normalizeEffort(level: string): string {
  if (level === "disabled" || level === "none") return "none";
  if (level === "enabled") return "high";
  return level;
}

/** 照 ZCode 三条默认 map 规则，把档位写进请求 body（原地浅合并，不改其它字段）。 */
export function applyReasoningLevelToBody(
  body: Record<string, unknown>,
  kind: ReasoningApiKind,
  level: string,
): Record<string, unknown> {
  const effort = normalizeEffort(level);
  if (kind === "anthropic-messages") {
    if (level === "disabled") {
      return { ...body, thinking: { type: "disabled" } };
    }
    return {
      ...body,
      thinking: { type: "adaptive" },
      output_config: { ...(body.output_config as object | undefined), effort },
    };
  }
  if (kind === "openai-responses") {
    return {
      ...body,
      reasoning: { ...(body.reasoning as object | undefined), effort },
    };
  }
  // openai-chat-completions：ZCode 同时写四个字段以兼容不同端点。
  const enabled = level !== "disabled" && level !== "none";
  return {
    ...body,
    thinking: { type: enabled ? "enabled" : "disabled" },
    enable_thinking: enabled,
    reasoning_effort: effort,
    reasoning: { ...(body.reasoning as object | undefined), effort },
  };
}
