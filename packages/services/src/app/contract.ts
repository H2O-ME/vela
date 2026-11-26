import { ServiceChannels } from "@vela/shared";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * 应用信息服务契约。
 *
 * 布局照 ZCode `packages/services/src/system/system.ts`：interface 与同名 const 同文件。
 */
export interface IAppService {
  /** `dataDir` 是 userData 目录：设置页用它告诉用户数据库与配置文件的落点。 */
  info(): Promise<{ version: string; platform: string; dataDir: string | null }>;
}

export const IAppService = createServiceDescriptor<IAppService>(ServiceChannels.App);
