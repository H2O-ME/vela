import { ServiceChannels } from "@vela/shared";
import type { ProviderView } from "@vela/shared";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * Provider 服务契约。
 *
 * 布局照 ZCode：interface 与同名 const 同文件。
 * `hasApiKey` 是唯一的密钥相关信息——密钥本体永不过 RPC。
 */
export interface IProviderService {
  list(): Promise<ProviderView[]>;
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
}

export const IProviderService = createServiceDescriptor<IProviderService>(
  ServiceChannels.Provider,
);
