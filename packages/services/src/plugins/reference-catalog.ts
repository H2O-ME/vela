import type { PluginReferenceCatalogEntry } from "@vela/shared";
import { enumeratePluginComponents } from "./components.js";
import { loadManifestFor } from "./overview.js";
import { readPluginManifestFromRoot } from "./manifest.js";
import {
  installedPluginPath,
  isDirectory,
  loadEnabledPlugins,
  loadInstalledPlugins,
  type PluginStorePaths,
} from "./store.js";

/**
 * 对话引用目录（Composer 插件引用的只读投影，照 ZCode
 * `zcodePluginReferenceCatalogEntry` + `pluginsMentionProvider` 的映射）。
 *
 * 数据分工（单写者 Host 版）：启用态/已装清单来自 store（权威），
 * listing 本地化字段来自该插件所属市场的本地快照条目（与商店同源、
 * 同一份结构化数据），组件清单来自已安装目录的枚举。
 *
 * 纪律（与 ZCode 一字不差）：
 * - 只展示 enabled 的插件：disabled 不进候选；
 * - 同名 manifest 冲突（多个 enabled 插件共享同一 `name`）保持可见
 *   但 `conflictingPluginIds` 非空 → Picker 禁选（V1 fail closed）；
 * - `skillQualifiedNames/mcpServerNames/subagentNames` 来自已装目录枚举，
 *   供运行时解析使用，不从展示文本倒推。
 */
export async function buildPluginReferenceCatalog(input: {
  paths: PluginStorePaths;
  storageRoot: string;
  cliConfigFile: string;
}): Promise<PluginReferenceCatalogEntry[]> {
  const { paths, storageRoot, cliConfigFile } = input;
  const installed = await loadInstalledPlugins(paths);
  const enabled = await loadEnabledPlugins(cliConfigFile);

  // 按 marketplace 分组读一次快照（商店条目全集在一份 manifest 里）。
  const manifestsByMarketplace = new Map<
    string,
    Promise<Awaited<ReturnType<typeof loadManifestFor>>>
  >();
  const manifestFor = async (marketplace: string) => {
    let pending = manifestsByMarketplace.get(marketplace);
    if (!pending) {
      pending = loadManifestFor(storageRoot, marketplace);
      manifestsByMarketplace.set(marketplace, pending);
    }
    return pending;
  };

  const enabledRecords = installed.filter(
    (record) => enabled[record.id] ?? true,
  );
  // 同名冲突判定（只看 enabled 集）：同名 ≥2 个即互为冲突。
  const idsByName = new Map<string, string[]>();
  for (const record of enabledRecords) {
    const ids = idsByName.get(record.name) ?? [];
    ids.push(record.id);
    idsByName.set(record.name, ids);
  }

  const entries: PluginReferenceCatalogEntry[] = [];
  for (const record of enabledRecords) {
    const root = installedPluginPath(storageRoot, record);
    if (!(await isDirectory(root))) continue;
    const manifest = await manifestFor(record.marketplace);
    const storeEntry = manifest?.plugins.find(
      (plugin) => plugin.name === record.name,
    );
    const listing = storeEntry?.listing;
    const pluginManifest = await readPluginManifestFromRoot(root).catch(
      () => null,
    );
    const groups = await enumeratePluginComponents(
      root,
      pluginManifest?.manifest ?? null,
    ).catch(() => []);
    const conflicting = (idsByName.get(record.name) ?? []).filter(
      (id) => id !== record.id,
    );
    const skillNames =
      groups.find((group) => group.kind === "skill")?.items.map((item) => item.name) ?? [];
    const mcpNames =
      groups.find((group) => group.kind === "mcp")?.items.map((item) => item.name) ?? [];
    const agentNames =
      groups.find((group) => group.kind === "agent")?.items.map((item) => item.name) ?? [];
    entries.push({
      pluginId: record.id,
      name: record.name,
      marketplace: record.marketplace,
      ...(listing?.icon ? { icon: listing.icon } : {}),
      ...(listing?.displayName ? { displayName: listing.displayName } : {}),
      ...(listing?.displayNameI18n
        ? { displayNameI18n: listing.displayNameI18n }
        : {}),
      ...(listing?.description ?? storeEntry?.description
        ? {
            description:
              listing?.description ?? storeEntry?.description ?? "",
          }
        : {}),
      ...(listing?.descriptionI18n
        ? { descriptionI18n: listing.descriptionI18n }
        : {}),
      ...(listing?.category ? { category: listing.category } : {}),
      enabled: true,
      conflictingPluginIds: conflicting,
      skillQualifiedNames: [...new Set(skillNames)].sort(),
      mcpServerNames: [...new Set(mcpNames)].sort(),
      subagentNames: [...new Set(agentNames)].sort(),
    });
  }
  return entries;
}
