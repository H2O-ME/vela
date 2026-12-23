import type {
  AvailablePluginSummary,
  InstalledPluginSummary,
  PluginComponentGroup,
  PluginMarketplaceSummary,
  PluginStoreListing,
  PluginsOverviewResult,
} from "@vela/shared";
import { componentKindsOf, enumeratePluginComponents } from "./components.js";
import {
  buildPluginId,
  getMarketplaceDir,
  installedPluginPath,
  loadEnabledPlugins,
  loadInstalledPlugins,
  loadKnownMarketplaces,
  type PluginStorePaths,
} from "./store.js";
import { redactPluginSource } from "./source-errors.js";
import type { InstalledPluginRecord, KnownMarketplaceRecord } from "./store.js";
import { pathExists, readMarketplaceSnapshotText } from "./store.js";
import {
  parseMarketplaceManifest,
  readPluginManifestFromRoot,
  type PluginMarketplaceManifest,
} from "./manifest.js";
import { isOfficialMarketplaceId } from "./defaults.js";

/**
 * 插件总览投影（marketplaces / availablePlugins / installedPlugins）。
 *
 * 纯读路径：从 store 三份权威文件 + 市场快照 manifest 拼出协议形状，
 * 不拉网、不写盘。`loadManifestFor` 与 ZCode 的 `loadMarketplaceManifestSync`
 * 同语义（快照缺失/损坏按无目录处理，不抛）。
 *
 * 并发读盘而非串行：冷启动时几百个目录条目逐个 await 读 manifest 会把
 * 首屏拖成秒级空白；每个市场的快照彼此独立，Promise.all 并行读取后
 * 按 known 顺序拼接，输出顺序与串行版本一致。
 */

/** 目录 componentTypes 白名单（只透传协议认得的类型，未知值丢弃）。 */
const KNOWN_COMPONENT_TYPES = new Set([
  "agent",
  "command",
  "skill",
  "hook",
  "mcp",
  "lsp",
  "ui",
]);

function toCatalogComponentTypes(
  values: readonly string[] | undefined,
): AvailablePluginSummary["componentTypes"] {
  if (!values) return undefined;
  const known = values.filter((value) => KNOWN_COMPONENT_TYPES.has(value));
  return known.length > 0
    ? (known as AvailablePluginSummary["componentTypes"])
    : undefined;
}

export async function loadManifestFor(
  storageRoot: string,
  marketplaceId: string,
): Promise<PluginMarketplaceManifest | null> {
  const text = await readMarketplaceSnapshotText(storageRoot, marketplaceId);
  if (text === null) return null;
  try {
    return parseMarketplaceManifest(JSON.parse(text) as unknown);
  } catch {
    return null;
  }
}

export function describeMarketplaceSource(
  source: KnownMarketplaceRecord["source"],
): string {
  switch (source.source) {
    case "url":
      return source.url ?? "";
    case "github":
      return source.repo ?? "";
    case "git":
      return redactPluginSource(source.url ?? "");
    case "file":
    case "directory":
      return source.path ?? "";
    default:
      return source.source;
  }
}

function toStoreListing(
  listing: import("./manifest.js").PluginStoreListing | undefined,
  entryDescription: string | undefined,
): PluginStoreListing | undefined {
  // 只透传协议字段：服务层 listing 带 displayNameI18n 等线下字段，
  // 若整对象展开会撞 shared strict schema（响应校验失败整页白屏）。
  const result: PluginStoreListing = {};
  if (listing?.displayName) result.displayName = listing.displayName;
  if (listing?.displayNameI18n) result.displayNameI18n = listing.displayNameI18n;
  if (listing?.descriptionI18n) result.descriptionI18n = listing.descriptionI18n;
  if (listing?.examplePromptsI18n) result.examplePromptsI18n = listing.examplePromptsI18n;
  const description = listing?.description ?? entryDescription;
  if (description) result.description = description;
  if (listing?.icon) result.icon = listing.icon;
  if (listing?.category) result.category = listing.category;
  if (listing?.homepage) result.homepage = listing.homepage;
  if (listing?.privacyPolicy) result.privacyPolicy = listing.privacyPolicy;
  if (listing?.termsOfService) result.termsOfService = listing.termsOfService;
  if (listing?.heroImage) result.heroImage = listing.heroImage;
  if (listing?.publisherType) result.publisherType = listing.publisherType;
  if (listing?.author) result.author = listing.author;
  if (listing?.authorUrl) result.authorUrl = listing.authorUrl;
  if (listing?.examplePrompts?.length) result.examplePrompts = listing.examplePrompts;
  if (listing?.requiresPaidPlan) result.requiresPaidPlan = true;
  if (listing?.regions?.length) result.regions = listing.regions;
  return Object.keys(result).length > 0 ? result : undefined;
}

function toComponentGroups(
  groups: Awaited<ReturnType<typeof enumeratePluginComponents>>,
): PluginComponentGroup[] {
  return groups.map((group) => ({
    kind: group.kind,
    items: group.items.map((item) => ({
      name: item.name,
      ...(item.description ? { description: item.description } : {}),
    })),
  }));
}

export async function buildOverview(input: {
  paths: PluginStorePaths;
  storageRoot: string;
  cliConfigFile: string;
  known: KnownMarketplaceRecord[];
}): Promise<PluginsOverviewResult> {
  const { paths, storageRoot, cliConfigFile, known } = input;
  const installed = await loadInstalledPlugins(paths);
  const enabled = await loadEnabledPlugins(cliConfigFile);
  const installedById = new Map(installed.map((record) => [record.id, record]));
  // 已安装插件的组件枚举缓存（available 与 installed 共用，避免重复扫盘）。
  const groupsByPluginId = new Map<
    string,
    Promise<Awaited<ReturnType<typeof enumeratePluginComponents>>>
  >();
  const groupsFor = (record: InstalledPluginRecord) => {
    let pending = groupsByPluginId.get(record.id);
    if (!pending) {
      pending = (async () => {
        const root = installedPluginPath(storageRoot, record);
        // 已安装插件的组件枚举必须带上真实 plugin.json：`.mcp.json` 与
        // manifest 内联字段（hooks/mcpServers）需要合并，否则详情页漏组件。
        const loaded = await readPluginManifestFromRoot(root).catch(() => null);
        return enumeratePluginComponents(root, loaded?.manifest ?? null);
      })().catch(() => []);
      groupsByPluginId.set(record.id, pending);
    }
    return pending;
  };

  const manifests = await Promise.all(
    known.map((record) => loadManifestFor(storageRoot, record.id)),
  );
  const marketplaces: PluginMarketplaceSummary[] = [];
  const availablePlugins: AvailablePluginSummary[] = [];
  for (const [index, record] of known.entries()) {
    const manifest = manifests[index] ?? null;
    marketplaces.push({
      id: record.id,
      name: record.name,
      source: describeMarketplaceSource(record.source),
      installLocation: getMarketplaceDir(storageRoot, record.id),
      ...(record.lastUpdated ? { lastUpdated: record.lastUpdated } : {}),
      ...(record.lastRefreshFailure
        ? { lastRefreshFailure: record.lastRefreshFailure }
        : {}),
      pluginCount: record.pluginCount,
      ...(record.description ? { description: record.description } : {}),
      isOfficial: isOfficialMarketplaceId(record.id),
      ...(manifest?.featured && manifest.featured.length > 0
        ? { featured: manifest.featured }
        : {}),
    });
    if (!manifest) continue;
    for (const entry of manifest.plugins) {
      const id = buildPluginId(entry.name, record.id);
      const isInstalled = installedById.has(id);
      const installedRecord = installedById.get(id);
      let componentTypes: AvailablePluginSummary["componentTypes"];
      if (installedRecord) {
        const groups = await groupsFor(installedRecord);
        const kinds = componentKindsOf(groups);
        // 已安装清单优先于目录宣传；"ui" 不从文件系统枚举（无 uiSurfaces
        // 运行时投影），目录宣传的 ui 标记保留——与 ZCode isUiPluginItem 同取向。
        const catalogKinds = toCatalogComponentTypes(entry.componentTypes);
        const merged = catalogKinds?.includes("ui")
          ? [...kinds, "ui" as const]
          : kinds;
        if (merged.length > 0) componentTypes = merged;
      } else {
        // 未安装条目也要把目录声明带出去：UI 应用插件分区、分类排序都靠它。
        componentTypes = toCatalogComponentTypes(entry.componentTypes);
      }
      const listing = toStoreListing(entry.listing, entry.description);
      const updateAvailable =
        isInstalled &&
        installedRecord !== undefined &&
        entry.version !== undefined &&
        installedRecord.version !== entry.version;
      availablePlugins.push({
        id,
        name: entry.name,
        marketplace: record.id,
        ...(entry.description ? { description: entry.description } : {}),
        ...(entry.version ? { version: entry.version } : {}),
        installed: isInstalled,
        ...(componentTypes ? { componentTypes } : {}),
        ...(listing ? { listing } : {}),
        ...(updateAvailable ? { updateAvailable: true } : {}),
      });
    }
  }

  // 已安装但市场目录已不存在（被移除/快照丢失）的插件：来源失效标记，
  // UI 据此标「来源缺失」警告并禁用更新（与 ZCode orphaned 同语义）。
  const availableIds = new Set(availablePlugins.map((plugin) => plugin.id));
  const orphanedById = new Map<string, boolean>(
    installed
      .filter((record) => !availableIds.has(record.id))
      .map((record) => [record.id, true]),
  );

  const installedPlugins: InstalledPluginSummary[] = [];
  for (const record of installed) {
    const root = installedPluginPath(storageRoot, record);
    const groups = await groupsFor(record);
    const packagePresent = await pathExists(root);
    installedPlugins.push({
      id: record.id,
      name: record.name,
      marketplace: record.marketplace,
      version: record.version,
      enabled: enabled[record.id] ?? true,
      scope: record.scope,
      installPath: root,
      nativeScope: record.scope === "workspace" ? "project" : "user",
      installedAt: record.installedAt,
      componentTypes: componentKindsOf(groups),
      components: toComponentGroups(groups),
      packagePresent,
      ...(orphanedById.get(record.id) ? { orphaned: true } : {}),
    });
  }

  return {
    marketplaces,
    availablePlugins,
    installedPlugins,
    capability: { supported: true },
  };
}

/** known 读取的薄封装（供投影与诊断共用，避免 service 层重复拼 paths）。 */
export async function loadKnownForOverview(
  paths: PluginStorePaths,
): Promise<KnownMarketplaceRecord[]> {
  return loadKnownMarketplaces(paths);
}
