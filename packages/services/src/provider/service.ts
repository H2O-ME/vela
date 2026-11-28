import type { Event } from "@vela/rpc";
import type { ProviderChange, ProviderView } from "@vela/shared";
import type { IProviderService } from "#src/provider/contract.js";
import type { ProviderRepository } from "#src/provider-repository.js";

/**
 * ProviderService 实现。
 *
 * 安全要点：本服务**只**返回 `ProviderView`（含 `hasApiKey` 布尔值）。
 * 密钥明文只存在于 Host 内存中 `resolveConfig` 的返回值里，
 * 任何情况下都不经此服务流出。
 */
export class ProviderService implements IProviderService {
  constructor(private readonly providers: ProviderRepository) {}

  onDynamicProviderChanged(): Event<ProviderChange> {
    return (listener) => this.providers.onDidChange(listener);
  }

  async list(): Promise<ProviderView[]> {
    return this.providers.listViews();
  }

  async upsert(input: {
    id?: string;
    name: string;
    kind: string;
    baseUrl?: string | null;
    apiKey?: string;
    models?: Array<{
      id: string;
      name: string;
      contextWindow: number | null;
      supportsTools: boolean;
      enabled: boolean;
    }>;
    enabled?: boolean;
  }): Promise<ProviderView> {
    return this.providers.upsert(input);
  }

  async remove(input: { providerId: string }): Promise<{ ok: true }> {
    this.providers.remove(input.providerId);
    return { ok: true };
  }
}
