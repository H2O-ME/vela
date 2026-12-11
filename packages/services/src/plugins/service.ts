import type { PluginsOverviewResult } from "@vela/shared";
import type { IPluginsService } from "./contract.js";

/**
 * 插件市场实现（照 ZCode `createPluginsService` 退役版）。
 *
 * Vela 没有插件安装体系：目录恒空、能力位 false。UI 只读展示「未接入」
 * 的事实，不渲染可安装列表——安装需要先有机能闭环的数据面，空转
 * 按钮只会误导（AGENTS.md「不要伪造入口」）。
 */
export function createPluginsService(): IPluginsService {
  return {
    async getOverview(_params: {
      workspacePath: string;
    }): Promise<PluginsOverviewResult> {
      void _params;
      return {
        marketplaces: [],
        availablePlugins: [],
        installedPlugins: [],
        capability: { supported: false },
      };
    },
  };
}
