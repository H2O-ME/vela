import type { ModelCatalogEntry } from "@vela/shared";

/**
 * 把 models.dev 目录条目对上用户配置的 Provider（Vela 特有，ZCode 用 Registry
 * 的 provider 归属直接解析）。
 *
 * 为什么要按 Provider 消歧：models.dev 里同一个 `modelId` 会出现在多个 provider
 * 下（例如 `gpt-4o` 同时挂在 openai / azure / openrouter），只按 modelId 精确
 * 匹配再要求唯一，会让跨 provider 重名模型的智能补全全部失效。
 *
 * 匹配优先级（先命中先返回）：
 * 1. 目录 providerId 与用户的 provider id 相等（用户直接用了目录 id）；
 * 2. 目录 providerId 与 provider kind 相等（`anthropic` / `openai-compatible`
 *    这类内置 kind 与目录命名一致）；
 * 3. 目录 providerId 与 provider 展示名相等（大小写不敏感）。
 * 都不命中再退回"全局唯一 modelId"；仍不唯一则不给推荐——不猜。
 */
export function resolveCatalogEntry(params: {
  catalog: readonly ModelCatalogEntry[];
  modelId: string;
  providerId?: string | null;
  providerKind?: string | null;
  providerName?: string | null;
}): ModelCatalogEntry | undefined {
  const needle = params.modelId.trim().toLowerCase();
  if (!needle) return undefined;
  const matches = params.catalog.filter(
    (entry) => entry.modelId.toLowerCase() === needle,
  );
  if (matches.length === 0) return undefined;

  const identities = [
    params.providerId?.trim().toLowerCase(),
    params.providerKind?.trim().toLowerCase(),
    params.providerName?.trim().toLowerCase(),
  ].filter((value): value is string => Boolean(value));

  for (const identity of identities) {
    const hit = matches.find(
      (entry) => entry.providerId.toLowerCase() === identity,
    );
    if (hit) return hit;
  }
  // 无身份线索（例如新建 Provider 尚未填 id）时，只有全局唯一才敢用。
  return matches.length === 1 ? matches[0] : undefined;
}
