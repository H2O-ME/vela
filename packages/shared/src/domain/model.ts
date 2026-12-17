import { z } from "zod";
import { checkEndpointUrl } from "../endpoint-url.js";

/**
 * 模型选择只描述"用哪个 Provider 的哪个模型"，不携带任何凭证。
 * 凭证按执行（execution）注入，见 provider 配置与 secret store。
 */
/**
 * 照 ZCode `packages/shared/src/model-selection.ts`：
 * 推理档位放在 `options.reasoningLevel`，协议层只约束非空字符串，合法档位由
 * 模型能力目录校验（Vela 对应 `ProviderModel.thoughtLevels`）。
 */
export const modelSelectionSchema = z
  .object({
    providerId: z.string().min(1),
    modelId: z.string().min(1),
    options: z
      .object({
        reasoningLevel: z.string().trim().min(1).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type ModelSelection = z.infer<typeof modelSelectionSchema>;

export const MODEL_REASONING_SEPARATOR = "$";

/** UI Picker 字符串（照 ZCode `formatModelPickerValue`；不是持久化格式）。 */
export function formatModelPickerValue(selection: ModelSelection | undefined): string {
  if (!selection) return "";
  const base = `${selection.providerId}/${selection.modelId}`;
  const reasoningLevel = selection.options?.reasoningLevel;
  return reasoningLevel
    ? `${base}${MODEL_REASONING_SEPARATOR}${reasoningLevel}`
    : base;
}

/** 解析 Picker 字符串（照 ZCode `parseModelPickerValue`）。 */
export function parseModelPickerValue(value: string): ModelSelection {
  const normalized = value.trim();
  const providerSeparator = normalized.indexOf("/");
  if (providerSeparator <= 0) {
    throw new Error(`模型选择缺少 Provider: ${normalized}`);
  }
  const providerId = normalized.slice(0, providerSeparator);
  const rawModelId = normalized.slice(providerSeparator + 1);
  const reasoningSeparator = rawModelId.indexOf(MODEL_REASONING_SEPARATOR);
  if (
    reasoningSeparator <= 0 ||
    reasoningSeparator >= rawModelId.length - 1
  ) {
    return modelSelectionSchema.parse({ providerId, modelId: rawModelId });
  }
  return modelSelectionSchema.parse({
    providerId,
    modelId: rawModelId.slice(0, reasoningSeparator),
    options: { reasoningLevel: rawModelId.slice(reasoningSeparator + 1) },
  });
}

export const providerKindSchema = z.enum(["openai-compatible", "anthropic"]);

export type ProviderKind = z.infer<typeof providerKindSchema>;

export const modelCapabilitiesSchema = z.object({
  contextWindow: z.number().int().positive().optional(),
  maxOutputTokens: z.number().int().positive().optional(),
  thoughtLevels: z.array(z.string().trim().min(1)).optional(),
}).strict();
export type ModelCapabilities = z.infer<typeof modelCapabilitiesSchema>;

export const providerDiscoveryInputSchema = z.object({
  providerId: z.string().min(1), force: z.boolean().optional(),
}).strict();
export type ProviderDiscoveryInput = z.infer<typeof providerDiscoveryInputSchema>;
export const providerDiscoveryResultSchema = z.object({
  status: z.enum(["ready", "empty", "unsupported", "authentication", "timeout", "unavailable", "changed"]),
  count: z.number().int().nonnegative(),
}).strict();
export type ProviderDiscoveryResult = z.infer<typeof providerDiscoveryResultSchema>;

export const providerModelSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    contextWindow: z.number().int().positive().nullable(),
    supportsTools: z.boolean(),
    /** Host 维护的供应商元数据和目录投影。顶层各项只记录用户覆盖。 */
    remote: modelCapabilitiesSchema.optional(),
    catalog: modelCapabilitiesSchema.optional(),
    /**
     * 模型是否可选。设置页允许逐个停用模型；缺省 true 兼容加这个字段之前
     * 落盘的旧 JSON（读取时由 schema 的 default 补齐）。
     */
    enabled: z.boolean().default(true),
    /**
     * 该模型可选的推理档位（照 ZCode `config.optionSpecs.reasoningLevel.values`）。
     * 缺席 = 能力未知；空数组 = 已知没有档位。Vela 的 provider 配置 UI 暂不暴露
     * 该字段，子智能体设置页在缺席时用静态候选降级。
     */
    thoughtLevels: z.array(z.string().min(1)).optional(),
    /**
     * 单次请求允许的最大输出 token（照 ZCode `optionSpecs.maxOutputTokens.max`）。
     * 缺席时压缩策略回落到默认 32k 预留；设置页与能力目录都可填。
     */
    maxOutputTokens: z.number().int().positive().optional(),
  })
  .strict();

export type ProviderModel = z.infer<typeof providerModelSchema>;

/** 对 UI 暴露的 Provider 视图：绝不包含密钥本体，只给出是否已配置。 */
export const providerViewSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    kind: providerKindSchema,
    baseUrl: z.string().nullable(),
    hasApiKey: z.boolean(),
    /** 已存的凭据暂时无法解密；hasApiKey 只表示目前可用。 */
    apiKeyUnavailable: z.literal(true).optional(),
    models: z.array(providerModelSchema),
    enabled: z.boolean(),
    isBuiltin: z.boolean(),
  })
  .strict();

export type ProviderView = z.infer<typeof providerViewSchema>;

/**
 * Provider endpoint。
 *
 * 只约束「必须 http(s)、不得内嵌凭据」；环回与私网是允许的
 * （Ollama / LM Studio / vLLM 都跑在本机），理由见 `endpoint-url.ts`。
 * 空串按「未填写」处理（内置供应商用默认 endpoint）。
 */
const providerBaseUrlSchema = z.string().superRefine((value, ctx) => {
  if (value.trim().length === 0) return;
  const checked = checkEndpointUrl(value);
  if (checked.ok) return;
  ctx.addIssue({
    code: "custom",
    message:
      checked.error === "unsupported_protocol"
        ? "Base URL 必须以 http:// 或 https:// 开头"
        : checked.error === "credentials"
          ? "请不要把账号密码写进 Base URL，密钥请填在 API Key 字段"
          : "Base URL 格式不正确",
  });
});

export const providerUpsertInputSchema = z
  .object({
    id: z.string().min(1).optional(),
    name: z.string().min(1),
    kind: providerKindSchema,
    baseUrl: providerBaseUrlSchema.nullable().optional(),
    /** 仅在用户提交新密钥时出现；空字符串表示"保留现有密钥"。 */
    apiKey: z.string().optional(),
    models: z.array(providerModelSchema).optional(),
    enabled: z.boolean().optional(),
  })
  .strict();

export type ProviderUpsertInput = z.infer<typeof providerUpsertInputSchema>;

/** Explicit cloud setup. Only the Host reads a previously saved API key. */
export const cloudModelSetupInputSchema = z.object({
  providerId: z.string().trim().min(1).optional(),
  name: z.string().trim().min(1),
  kind: providerKindSchema,
  baseUrl: z.string().trim().min(1).nullable(),
  modelId: z.string().trim().min(1),
  apiKey: z.string().trim().min(1).optional(),
}).strict();

export const cloudModelSetupResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), provider: providerViewSchema }).strict(),
  z.object({
    ok: z.literal(false),
    reason: z.enum(["address", "missing-key", "unreadable-key", "key-storage", "endpoint-changed", "authentication",
      "permission", "model", "rate-limit", "timeout", "network", "service", "response", "changed"]),
  }).strict(),
]);

export type CloudModelSetupInput = z.infer<typeof cloudModelSetupInputSchema>;
export type CloudModelSetupResult = z.infer<typeof cloudModelSetupResultSchema>;

/**
 * Provider 变更事件（ZCode `useModelProviders` 的 onDidChange 双通道；会话事件同款模式）。
 */
export const providerChangeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("upserted"), provider: providerViewSchema }),
  z.object({ kind: z.literal("removed"), providerId: z.string().min(1) }),
]);

export type ProviderChange = z.infer<typeof providerChangeSchema>;
