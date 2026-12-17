import { z } from "zod";

/**
 * 插件市场契约（照 ZCode `packages/shared/src/plugin-types.ts` 子集）。
 *
 * 形状逐字对齐：marketplaces / availablePlugins / installedPlugins / capability。
 * Host 的 `IPluginsService` 是唯一状态所有者（known marketplaces / installed /
 * 启用态）；技能、命令、子代理的发现只读它的投影，不另存第二份状态。
 * 市场 manifest 是 Claude 兼容的 `.claude-plugin/marketplace.json` 格式
 * （见 services 的 plugins/manifest.ts），这里只声明频道边界的形状。
 */

/** 市场刷新失败记录（快照保留时投影给 UI；官方 Claude 市场的失败 UI 侧静默）。 */
export const pluginMarketplaceRefreshFailureSchema = z
  .object({
    code: z.string(),
    failedAt: z.string(),
    message: z.string(),
  })
  .strict();
export type PluginMarketplaceRefreshFailure = z.infer<
  typeof pluginMarketplaceRefreshFailureSchema
>;

export const pluginMarketplaceSummarySchema = z
  .object({
    id: z.string(),
    name: z.string(),
    source: z.string(),
    installLocation: z.string().optional(),
    lastUpdated: z.string().optional(),
    lastRefreshFailure: pluginMarketplaceRefreshFailureSchema.optional(),
    pluginCount: z.number().int().nonnegative(),
    description: z.string().optional(),
    isOfficial: z.boolean(),
    /** 市场 manifest 的 featured 名单（公开分段精选区；缺失即空）。 */
    featured: z.array(z.string()).optional(),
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
  // 插件自带交互界面（uiSurfaces）；Vela 一期只能展示分区，不提供打开。
  "ui",
]);
export type PluginComponentType = z.infer<typeof pluginComponentTypeSchema>;

export const pluginScopeSchema = z.enum(["workspace", "user"]);
export type PluginScope = z.infer<typeof pluginScopeSchema>;

/**
 * 商店条目的展示信息（市场条目 listing 的线上有界投影）。
 * 形状与 ZCode `PluginEntryStoreListing` 同：displayName/category/author/
 * homepage/icon 等全部可选；缺失即省略，UI 按降级处理（字母头像、
 * 隐藏区块），不伪造默认值。regions 只带 cn/global（登录区域过滤），
 * Vela 无登录区域时 UI 不据此隐藏。
 */
export const pluginStoreListingSchema = z
  .object({
    displayName: z.string().optional(),
    displayNameI18n: z.record(z.string(), z.string()).optional(),
    descriptionI18n: z.record(z.string(), z.string()).optional(),
    examplePromptsI18n: z.record(z.string(), z.array(z.string())).optional(),
    description: z.string().optional(),
    icon: z.string().optional(),
    category: z.string().optional(),
    homepage: z.string().optional(),
    privacyPolicy: z.string().optional(),
    termsOfService: z.string().optional(),
    heroImage: z.string().optional(),
    publisherType: z.enum(["official", "community"]).optional(),
    author: z.string().optional(),
    authorUrl: z.string().optional(),
    examplePrompts: z.array(z.string()).optional(),
    requiresPaidPlan: z.boolean().optional(),
    regions: z.array(z.enum(["cn", "global"])).optional(),
  })
  .strict();
export type PluginStoreListing = z.infer<typeof pluginStoreListingSchema>;

/** 单个组件条目（已安装插件详情的清单明细：名称 + 可选描述）。 */
export const pluginComponentItemSchema = z
  .object({
    name: z.string(),
    description: z.string().optional(),
  })
  .strict();
export type PluginComponentItem = z.infer<typeof pluginComponentItemSchema>;

/** 详情页组件分区（kind + 计数 + 明细；明细来自 Host 结构化枚举，非 UI 倒推）。 */
export const pluginComponentGroupSchema = z
  .object({
    kind: z.enum(["agent", "command", "skill", "hook", "mcp"]),
    items: z.array(pluginComponentItemSchema),
  })
  .strict();
export type PluginComponentGroup = z.infer<typeof pluginComponentGroupSchema>;

export const availablePluginSummarySchema = z
  .object({
    id: z.string(),
    name: z.string(),
    marketplace: z.string(),
    description: z.string().optional(),
    version: z.string().optional(),
    installed: z.boolean(),
    componentTypes: z.array(pluginComponentTypeSchema).optional(),
    listing: pluginStoreListingSchema.optional(),
    /** 已安装且市场上有更新版本（Host 按已安装版本≠市场版本判定，UI 不猜）。 */
    updateAvailable: z.boolean().optional(),
    /** True 表示该插件已安装但其市场目录已不存在（来源已失效，UI 标警告）。 */
    orphaned: z.boolean().optional(),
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
    /** 已安装但原市场目录已不存在（被移除/快照丢失）：来源失效，UI 标警告并禁用更新。 */
    orphaned: z.boolean().optional(),
    /** 详情页组件明细（Host 结构化枚举；市场条目未落盘时为空数组）。 */
    components: z.array(pluginComponentGroupSchema).optional(),
    /** 安装路径是否存在；false 时 UI 标「来源缺失/文件缺失」警告。 */
    packagePresent: z.boolean().optional(),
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

/**
 * 对话引用目录条目（照 ZCode `zcodePluginReferenceCatalogEntrySchema` 子集）：
 * 只承载 Composer 的只读引用投影（插件图标/本地化名/描述/启用态/冲突），
 * 不替代商店管理接口。`conflictingPluginIds` 非空 = 同名 manifest 的
 * V1 fail-closed 冲突：Picker 禁选并展示原因。
 * Vela 无 session-owned authority 区分（单窗口单 Host），不带 authority 字段。
 */
export const pluginReferenceCatalogEntrySchema = z
  .object({
    pluginId: z.string().min(1),
    name: z.string().min(1),
    marketplace: z.string().min(1),
    icon: z.string().optional(),
    displayName: z.string().optional(),
    displayNameI18n: z.record(z.string(), z.string()).optional(),
    description: z.string().optional(),
    descriptionI18n: z.record(z.string(), z.string()).optional(),
    category: z.string().optional(),
    enabled: z.boolean(),
    conflictingPluginIds: z.array(z.string()),
    skillQualifiedNames: z.array(z.string()),
    mcpServerNames: z.array(z.string()),
    subagentNames: z.array(z.string()).default([]),
  })
  .strict();
export type PluginReferenceCatalogEntry = z.infer<
  typeof pluginReferenceCatalogEntrySchema
>;

export const pluginReferenceCatalogResultSchema = z
  .object({
    plugins: z.array(pluginReferenceCatalogEntrySchema),
  })
  .strict();
export type PluginReferenceCatalogResult = z.infer<
  typeof pluginReferenceCatalogResultSchema
>;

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

/**
 * 市场管理与安装的频道参数（与 ZCode `plugins.ts` 一致）。
 *
 * `scope` 是插件的安装作用域：`user` 只影响当前用户（默认），
 * `workspace` 只影响当前工作区。Vela 一期只实现 `user` 语义
 * （启用态存用户级 installed 记录），`workspace` 在服务层明确拒绝
 * 并给出可读错误，不静默降级——静默降级会让用户以为改了工作区隔离，
 * 实际改的是全局（ZCode 同款纪律）。
 */
const pluginMutationBaseSchema = z.object({
  workspacePath: z.string().min(1),
  pluginName: z.string().min(1),
  marketplace: z.string().min(1),
  scope: pluginScopeSchema.optional(),
});

export const pluginsAddMarketplaceParamsSchema = z
  .object({
    workspacePath: z.string().min(1),
    source: z.string().min(1),
  })
  .strict();
export type PluginsAddMarketplaceParams = z.infer<
  typeof pluginsAddMarketplaceParamsSchema
>;

export const pluginsRemoveMarketplaceParamsSchema = z
  .object({
    workspacePath: z.string().min(1),
    marketplace: z.string().min(1),
  })
  .strict();
export type PluginsRemoveMarketplaceParams = z.infer<
  typeof pluginsRemoveMarketplaceParamsSchema
>;

export const pluginsUpdateMarketplaceParamsSchema = z
  .object({
    workspacePath: z.string().min(1),
    marketplace: z.string().min(1).optional(),
  })
  .strict();
export type PluginsUpdateMarketplaceParams = z.infer<
  typeof pluginsUpdateMarketplaceParamsSchema
>;

export const pluginsInstallParamsSchema = pluginMutationBaseSchema.strict();
export type PluginsInstallParams = z.infer<
  typeof pluginsInstallParamsSchema
>;

export const pluginsUninstallParamsSchema = pluginMutationBaseSchema.strict();
export type PluginsUninstallParams = z.infer<
  typeof pluginsUninstallParamsSchema
>;

export const pluginsSetEnabledParamsSchema = pluginMutationBaseSchema
  .extend({
    // 与 ZCode 同字段：nativeScope 是启用态的原生作用域细分，
    // Vela 一期只写 user/project/local 的 user 一档，字段保留以便
    // 后续 workspace 作用域落地时协议不用再改版。
    nativeScope: z.enum(["user", "project", "local"]).optional(),
    enabled: z.boolean(),
  })
  .strict();
export type PluginsSetEnabledParams = z.infer<
  typeof pluginsSetEnabledParamsSchema
>;

/** 管理类变更的统一结果：与 ZCode 的 void 不同，Vela 把新总览随结果返回，UI 不必再发一次 getOverview。 */
export const pluginsMutationResultSchema = z
  .object({
    overview: pluginsOverviewResultSchema,
  })
  .strict();
export type PluginsMutationResult = z.infer<
  typeof pluginsMutationResultSchema
>;
