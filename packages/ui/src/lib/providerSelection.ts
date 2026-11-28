import type { ProviderView } from "@vela/shared";

/**
 * 草稿页 / 新建任务的默认模型。
 *
 * 对齐 ZCode：取第一个已启用且有密钥的 Provider 的第一个启用模型。
 * 单独抽出是为了让 composer 菜单显示的模型与 `createSession` 实际请求的
 * 模型同源，避免草稿页显示「选择模型」、发送后却落到另一个模型。
 */
export function pickDefaultModel(
  providers: readonly ProviderView[],
): { providerId: string; modelId: string } | null {
  const provider = providers.find((entry) => entry.hasApiKey && entry.enabled);
  const model = provider?.models.find((entry) => entry.enabled);
  if (!provider || !model) return null;
  return { providerId: provider.id, modelId: model.id };
}