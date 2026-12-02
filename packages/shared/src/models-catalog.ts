import { z } from "zod";

/**
 * 模型能力目录的数据契约（数据源 models.dev 的 api.json，用户提供，对照
 * ZCode 的 Registry 模型能力视图 `optionSpecs.reasoningLevel.values`）。
 *
 * Vela 没有 ZCode 的 Registry 下发体系，模型是用户 BYOK 手填的；目录只作为
 * **可选的能力补全**：设置页按 provider/model 名匹配后自动填入名称、上下文
 * 窗口与推理档位候选，用户仍可手改。缺目录/网络失败时降级为手填，不影响
 * 会话可用。
 */
export const modelCatalogEntrySchema = z
  .object({
    /** models.dev 的 provider id。 */
    providerId: z.string(),
    /** models.dev 的模型 id（可能是 `lab/model` 形式）。 */
    modelId: z.string(),
    name: z.string(),
    description: z.string().optional(),
    /** 推理档位候选（type=effort 的 values）；缺席=不支持推理。 */
    reasoningLevels: z.array(z.string()).optional(),
    contextWindow: z.number().int().positive().nullable().optional(),
    maxOutputTokens: z.number().int().positive().optional(),
  })
  .strict();

export type ModelCatalogEntry = z.infer<typeof modelCatalogEntrySchema>;

export const modelsCatalogStatusSchema = z.enum([
  "ready",
  "loading",
  "unavailable",
]);

export const modelsCatalogStateSchema = z
  .object({
    status: modelsCatalogStatusSchema,
    /** 上次成功拉取时间（毫秒 epoch），用于 UI 显示新鲜度。 */
    fetchedAt: z.number().int().nonnegative().nullable(),
    entries: z.array(modelCatalogEntrySchema),
  })
  .strict();

export type ModelsCatalogState = z.infer<typeof modelsCatalogStateSchema>;
