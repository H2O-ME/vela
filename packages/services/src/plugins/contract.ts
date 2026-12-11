import { ServiceChannels } from "@vela/shared";
import type { PluginsOverviewResult } from "@vela/shared";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * 插件市场服务契约（照 ZCode `packages/services/src/plugins/plugins.ts`）。
 *
 * Vela 没有 marketplace 仓库与安装目录：`getOverview` 恒返回空目录 +
 * `capability.supported=false`（与 ZCode Agent 模式退役实现同结论）。
 * 管理类方法在 Vela 没有对应能力，不声明——不伪造可调用的假方法。
 */
export interface IPluginsService {
  getOverview(params: {
    workspacePath: string;
  }): Promise<PluginsOverviewResult>;
}

export const IPluginsService = createServiceDescriptor<IPluginsService>(
  ServiceChannels.Plugins,
);
