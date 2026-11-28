import { z } from "zod";

/**
 * 模型选择只描述"用哪个 Provider 的哪个模型"，不携带任何凭证。
 * 凭证按执行（execution）注入，见 provider 配置与 secret store。
 */
export const modelSelectionSchema = z
  .object({
    providerId: z.string().min(1),
    modelId: z.string().min(1),
  })
  .strict();

export type ModelSelection = z.infer<typeof modelSelectionSchema>;

export const providerKindSchema = z.enum(["openai-compatible", "anthropic"]);

export type ProviderKind = z.infer<typeof providerKindSchema>;

export const providerModelSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    contextWindow: z.number().int().positive().nullable(),
    supportsTools: z.boolean(),
    /**
     * 模型是否可选。设置页允许逐个停用模型；缺省 true 兼容加这个字段之前
     * 落盘的旧 JSON（读取时由 schema 的 default 补齐）。
     */
    enabled: z.boolean().default(true),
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
    models: z.array(providerModelSchema),
    enabled: z.boolean(),
    isBuiltin: z.boolean(),
  })
  .strict();

export type ProviderView = z.infer<typeof providerViewSchema>;

export const providerUpsertInputSchema = z
  .object({
    id: z.string().min(1).optional(),
    name: z.string().min(1),
    kind: providerKindSchema,
    baseUrl: z.string().nullable().optional(),
    /** 仅在用户提交新密钥时出现；空字符串表示"保留现有密钥"。 */
    apiKey: z.string().optional(),
    models: z.array(providerModelSchema).optional(),
    enabled: z.boolean().optional(),
  })
  .strict();

export type ProviderUpsertInput = z.infer<typeof providerUpsertInputSchema>;

/**
 * Provider 变更事件（ZCode `useModelProviders` 的 onDidChange 双通道；会话事件同款模式）。
 */
export const providerChangeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("upserted"), provider: providerViewSchema }),
  z.object({ kind: z.literal("removed"), providerId: z.string().min(1) }),
]);

export type ProviderChange = z.infer<typeof providerChangeSchema>;
