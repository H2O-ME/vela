import { ServiceChannels } from "@vela/shared";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * 应用信息服务契约。
 *
 * 布局照 ZCode `packages/services/src/system/system.ts`：interface 与同名 const 同文件。
 */
export interface IAppService {
  info(): Promise<{ version: string; platform: string; homeDir: string | null }>;
}

export const IAppService = createServiceDescriptor<IAppService>(ServiceChannels.App);
