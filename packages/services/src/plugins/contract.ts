import { ServiceChannels } from "@vela/shared";
import type {
  PluginReferenceCatalogResult,
  PluginsAddMarketplaceParams,
  PluginsInstallParams,
  PluginsMutationResult,
  PluginsOverviewResult,
  PluginsRemoveMarketplaceParams,
  PluginsSetEnabledParams,
  PluginsUninstallParams,
  PluginsUpdateMarketplaceParams,
} from "@vela/shared";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * 插件市场服务契约（照 ZCode `packages/services/src/plugins/plugins.ts`）。
 *
 * 与 ZCode 的方法表逐字同名：getOverview / addMarketplace / removeMarketplace /
 * updateMarketplace / installPlugin / uninstallPlugin / setPluginEnabled。
 *
 * Vela 与 ZCode 的差异只有一处且是故意的：
 * - ZCode 的变更方法返回 void，UI 变更后自己再拉一次 overview；
 * - Vela 的变更方法返回 `{ overview }`——UI 拿到新总览直接渲染，
 *   少一次往返，也避免"变更成功但重拉失败时 UI 还停在旧状态"的窗口。
 *
 * 状态所有权：本服务是插件世界唯一的可变状态所有者（known marketplaces /
 * installed 记录 / 启用态）；技能、命令、子代理的发现只读它的投影，
 * 不另存第二份队列（见 service.ts 的投影接口）。
 */
export interface IPluginsService {
  getOverview(params: {
    workspacePath: string;
  }): Promise<PluginsOverviewResult>;
  /** 对话引用目录（Composer @ 面板插件分组的只读投影；照 ZCode referenceCatalog）。 */
  getReferenceCatalog(params: {
    workspacePath: string;
  }): Promise<PluginReferenceCatalogResult>;
  addMarketplace(params: PluginsAddMarketplaceParams): Promise<PluginsMutationResult>;
  removeMarketplace(
    params: PluginsRemoveMarketplaceParams,
  ): Promise<PluginsMutationResult>;
  updateMarketplace(
    params: PluginsUpdateMarketplaceParams,
  ): Promise<PluginsMutationResult>;
  installPlugin(params: PluginsInstallParams): Promise<PluginsMutationResult>;
  uninstallPlugin(
    params: PluginsUninstallParams,
  ): Promise<PluginsMutationResult>;
  setPluginEnabled(
    params: PluginsSetEnabledParams,
  ): Promise<PluginsMutationResult>;
}

export const IPluginsService = createServiceDescriptor<IPluginsService>(
  ServiceChannels.Plugins,
);
