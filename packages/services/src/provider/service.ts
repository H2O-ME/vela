import type { Event } from "@vela/rpc";
import { checkEndpointUrl, modelSelectionSchema } from "@vela/shared";
import type { CloudModelSetupInput, CloudModelSetupResult, ProviderChange, ProviderView, ProviderDiscoveryInput, ProviderDiscoveryResult, ProviderUpsertInput } from "@vela/shared";
import { discoverProviderModels, modelBaseUrl, probeCloudModel } from "@vela/provider";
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

  async getPreferredModel(): Promise<string | null> {
    const raw = this.providers.readPreferredModel();
    if (raw === null) return null;
    try {
      // Host 侧校验：坏 JSON / 过旧形状按缺席处理，UI 不需要处理脏数据。
      modelSelectionSchema.parse(JSON.parse(raw));
      return raw;
    } catch {
      return null;
    }
  }

  async setPreferredModel(input: { value: string | null }): Promise<void> {
    if (input.value === null) {
      this.providers.writePreferredModel(null);
      return;
    }
    // 写入前校验形状，拒绝把任意字符串塞进偏好槽（审计 A2 的 Host 侧门禁）。
    modelSelectionSchema.parse(JSON.parse(input.value));
    this.providers.writePreferredModel(input.value);
  }

  async connectCloudModel(input: CloudModelSetupInput): Promise<CloudModelSetupResult> {
    const findExisting = () => this.providers.listViews().find((p) => p.id === input.providerId);
    const existing = input.providerId ? findExisting() : undefined;
    if (input.providerId && !existing) return { ok: false, reason: "changed" };
    const destination = checkEndpointUrl(input.baseUrl ?? modelBaseUrl(input.kind, null));
    if (!destination.ok || !destination.url || destination.url.protocol !== "https:" ||
        /[?#]/.test(destination.url.href)) {
      return { ok: false, reason: "address" };
    }

    if (!input.apiKey && existing?.apiKeyUnavailable) return { ok: false, reason: "unreadable-key" };
    if (!input.apiKey && existing?.hasApiKey &&
        (existing.kind !== input.kind ||
         modelBaseUrl(existing.kind, existing.baseUrl) !== modelBaseUrl(input.kind, input.baseUrl))) {
      return { ok: false, reason: "endpoint-changed" };
    }
    const key = input.apiKey ?? (existing ? this.providers.readSecret(existing.id) : null);
    if (!key) return { ok: false, reason: "missing-key" };
    const reason = await probeCloudModel({
      providerId: existing?.id ?? "cloud-setup", modelId: input.modelId,
      kind: input.kind, baseUrl: input.baseUrl, apiKey: key,
    });
    if (reason) return { ok: false, reason };

    const latest = existing ? findExisting() : undefined;
    if (existing && (!latest || latest.kind !== existing.kind || latest.baseUrl !== existing.baseUrl ||
        latest.apiKeyUnavailable !== existing.apiKeyUnavailable ||
        (!input.apiKey && this.providers.readSecret(existing.id) !== key))) {
      return { ok: false, reason: "changed" };
    }
    const models = [...(latest?.models ?? [])];
    const index = models.findIndex((model) => model.id === input.modelId);
    if (index >= 0) {
      models[index] = { ...models[index]!, enabled: true };
    } else {
      models.push({ id: input.modelId, name: input.modelId, contextWindow: null, enabled: true, supportsTools: true });
    }
    try {
      const provider = this.providers.upsert({
        ...(latest ? { id: latest.id } : {}), name: latest?.name ?? input.name,
        kind: input.kind, baseUrl: input.baseUrl, enabled: true, models,
        ...(input.apiKey ? { apiKey: input.apiKey } : {}),
      });
      return { ok: true, provider };
    } catch (error) {
      if (error instanceof Error && error.message === "provider.credential-storage-unavailable") {
        return { ok: false, reason: "key-storage" };
      }
      throw error;
    }
  }

  private readonly pending = new Map<string, { version: number; promise: Promise<ProviderDiscoveryResult> }>();
  private readonly lastSync = new Map<string, { version: number; time: number; result: ProviderDiscoveryResult }>();

  async discoverModels({ providerId, force }: ProviderDiscoveryInput): Promise<ProviderDiscoveryResult> {
    const version = this.providers.version(providerId);
    const current = this.pending.get(providerId);
    if (current?.version === version) return current.promise;
    const cached = this.lastSync.get(providerId);
    if (!force && cached?.version === version && Date.now() - cached.time < 15 * 60_000) return cached.result;
    const promise = this.syncModels(providerId, version);
    this.pending.set(providerId, { version, promise });
    try { return await promise; }
    finally {
      if (this.pending.get(providerId)?.promise === promise) this.pending.delete(providerId);
    }
  }

  private async syncModels(id: string, version: number): Promise<ProviderDiscoveryResult> {
    const provider = this.providers.listViews().find((entry) => entry.id === id);
    if (!provider?.enabled || !provider.hasApiKey) return { status: "unavailable", count: 0 };
    const config = this.providers.resolveConfig(id);
    if (!config?.apiKey) return { status: "unavailable", count: 0 };
    const discovery = await discoverProviderModels({ ...config, apiKey: config.apiKey });
    if (version !== this.providers.version(id)) return { status: "changed", count: 0 };
    const result = { status: discovery.status, count: discovery.models.length };
    if (result.status !== "ready") return result;
    const additions = new Map(discovery.models.map((item) => [item.id, item]));
    const models = provider.models.map((model) => {
      const remote = additions.get(model.id);
      additions.delete(model.id);
      return remote ? { ...model, remote: remote.capabilities } : model;
    });
    for (const item of additions.values()) {
      models.push({ id: item.id, name: item.name, enabled: false, supportsTools: true,
        contextWindow: null, remote: item.capabilities });
    }
    if (JSON.stringify(models) !== JSON.stringify(provider.models)) {
      this.providers.upsert({ id, kind: provider.kind, name: provider.name, models });
    }
    this.lastSync.set(id, { version: this.providers.version(id), time: Date.now(), result });
    return result;
  }

  async upsert(input: ProviderUpsertInput): Promise<ProviderView> {
    if (input.id && !input.apiKey) {
      const saved = this.providers.listViews().find((provider) => provider.id === input.id);
      if (saved?.hasApiKey || saved?.apiKeyUnavailable) {
        const baseUrl = input.baseUrl === undefined ? saved.baseUrl : input.baseUrl;
        if (input.kind !== saved.kind || modelBaseUrl(input.kind, baseUrl) !== modelBaseUrl(saved.kind, saved.baseUrl)) {
          throw new Error("接口地址或协议已改变，请重新输入用于此地址的 API Key。");
        }
      }
    }
    const previous = input.id ? this.providers.listViews().find((item) => item.id === input.id) : undefined;
    const sameEndpoint = previous && previous.kind === input.kind && (input.baseUrl === undefined || input.baseUrl === previous.baseUrl);
    const known = new Map(previous?.models.map((item) => [item.id, item.remote]));
    const models = (input.models ?? previous?.models)?.map(({ catalog: _catalog, remote: _remote, ...model }) => {
      const remote = sameEndpoint && known.get(model.id);
      return remote ? { ...model, remote } : model;
    });
    return this.providers.upsert({ ...input, ...(models ? { models } : {}) });
  }

  async remove(input: { providerId: string }): Promise<{ ok: true }> {
    this.providers.remove(input.providerId);
    return { ok: true };
  }
}
