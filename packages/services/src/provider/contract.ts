import { ServiceChannels } from "@vela/shared";
import type { CloudModelSetupInput, CloudModelSetupResult, ProviderChange, ProviderView } from "@vela/shared";
import type { Event } from "@vela/rpc";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * Provider 服务契约。
 *
 * 布局照 ZCode：interface 与同名 const 同文件。
 * `hasApiKey` 是唯一的密钥相关信息——密钥本体永不过 RPC。
 */
export interface IProviderService {
  list(): Promise<ProviderView[]>;
  connectCloudModel(input: CloudModelSetupInput): Promise<CloudModelSetupResult>;
  upsert(input: {
    id?: string;
    name: string;
    kind: string;
    baseUrl?: string | null;
    /** 空字符串或缺省表示"保留现有密钥"；UI 从不回传密钥本体。 */
    apiKey?: string;
    models?: Array<{
      id: string;
      name: string;
      contextWindow: number | null;
      supportsTools: boolean;
      enabled: boolean;
    }>;
    enabled?: boolean;
  }): Promise<ProviderView>;
  remove(input: { providerId: string }): Promise<{ ok: true }>;
  /** Provider 视图的实时源（ZCode onDidChange 双通道）：upsert / remove 都推。 */
  onDynamicProviderChanged(params: Record<string, never>): Event<ProviderChange>;
}

export const IProviderService = createServiceDescriptor<IProviderService>(
  ServiceChannels.Provider,
);
