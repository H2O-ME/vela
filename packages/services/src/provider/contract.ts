import { ServiceChannels } from "@vela/shared";
import type { CloudModelSetupInput, CloudModelSetupResult, ProviderChange, ProviderView } from "@vela/shared";
import type { Event } from "@vela/rpc";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * Provider 服务契约。
 *
 * 布局照 ZCode：interface 与同名 const 同文件。
 * 视图仅报告凭据能否使用，密钥本体留在 Host。
 */
export interface IProviderService {
  list(): Promise<ProviderView[]>;
  /**
   * 首选模型偏好（向导验证并选用后记住；审计 A2）。
   *
   * Host 持久化（settings KV），多窗口共享；无偏好返回 null，UI 回退首个可用模型。
   * 形状用松散 JSON 字符串承载，Host 侧按 ModelSelection schema 校验，坏值即缺席。
   */
  getPreferredModel(): Promise<string | null>;
  /** 记住首选模型（传入完整 ModelSelection JSON）；null = 清除偏好。 */
  setPreferredModel(input: { value: string | null }): Promise<void>;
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
