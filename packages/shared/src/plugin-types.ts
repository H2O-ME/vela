import { z } from "zod";

/**
 * 插件市场契约（照 ZCode `packages/shared/src/plugin-types.ts` 子集）。
 *
 * 形状逐字对齐：marketplaces / availablePlugins / installedPlugins / capability。
 * Vela 没有插件安装体系（无 marketplace 仓库、无安装目录），overview 恒返回
 * 空目录 + `capability.supported=false`——与 ZCode Agent 模式退役后的
 * `createRetiredOverview()` 同结论。UI 只读展示该事实，不伪造可安装列表。
 */

export const pluginMarketplaceSummarySchema = z
  .object({
    id: z.string(),
    name: z.string(),
    source: z.string(),
    installLocation: z.string().optional(),
    lastUpdated: z.string().optional(),
    pluginCount: z.number().int().nonnegative(),
    description: z.string().optional(),
    isOfficial: z.boolean(),
  })
  .strict();
export type PluginMarketplaceSummary = z.infer<
  typeof pluginMarketplaceSummarySchema
>;

export const pluginComponentTypeSchema = z.enum([
  "agent",
  "command",
  "skill",
  "hook",
  "mcp",
  "lsp",
]);
export type PluginComponentType = z.infer<typeof pluginComponentTypeSchema>;

export const pluginScopeSchema = z.enum(["workspace", "user"]);
export type PluginScope = z.infer<typeof pluginScopeSchema>;

export const availablePluginSummarySchema = z
  .object({
    id: z.string(),
    name: z.string(),
    marketplace: z.string(),
    description: z.string().optional(),
    version: z.string().optional(),
    installed: z.boolean(),
    componentTypes: z.array(pluginComponentTypeSchema).optional(),
  })
  .strict();
export type AvailablePluginSummary = z.infer<
  typeof availablePluginSummarySchema
>;

export const installedPluginSummarySchema = z
  .object({
    id: z.string(),
    name: z.string(),
    marketplace: z.string(),
    description: z.string().optional(),
    version: z.string().optional(),
    enabled: z.boolean(),
    scope: pluginScopeSchema,
    installPath: z.string().optional(),
    nativeScope: z.enum(["user", "project", "local"]).optional(),
    projectPath: z.string().optional(),
    installedAt: z.string().optional(),
    componentTypes: z.array(pluginComponentTypeSchema).optional(),
  })
  .strict();
export type InstalledPluginSummary = z.infer<
  typeof installedPluginSummarySchema
>;

export const pluginsCapabilitySchema = z
  .object({
    supported: z.boolean(),
    reason: z.enum(["desktop_only", "missing_cli"]).optional(),
  })
  .strict();
export type PluginsCapability = z.infer<typeof pluginsCapabilitySchema>;

export const pluginsOverviewResultSchema = z
  .object({
    marketplaces: z.array(pluginMarketplaceSummarySchema),
    availablePlugins: z.array(availablePluginSummarySchema),
    installedPlugins: z.array(installedPluginSummarySchema),
    capability: pluginsCapabilitySchema,
  })
  .strict();
export type PluginsOverviewResult = z.infer<typeof pluginsOverviewResultSchema>;

export const pluginsOverviewParamsSchema = z
  .object({
    workspacePath: z.string().min(1),
  })
  .strict();
export type PluginsOverviewParams = z.infer<typeof pluginsOverviewParamsSchema>;
