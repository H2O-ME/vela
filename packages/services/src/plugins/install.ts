import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  DEFAULT_PLUGIN_VERSION,
  readPluginManifestFromRoot,
  type PluginMarketplaceEntry,
  type PluginMarketplaceManifest,
} from "./manifest.js";
import { resolvePluginSourceRoot } from "./sources.js";
import { cleanupBestEffort } from "./source-errors.js";
import {
  activateDirectory,
  buildPluginId,
  getMarketplaceDir,
  getPluginCacheDir,
  parsePluginId,
  writeJsonToDir,
  type InstalledPluginRecord,
} from "./store.js";
import { loadManifestFor } from "./overview.js";

/**
 * 插件安装：依赖闭包展开 + 源物化 + 原子激活（移植 ZCode 的
 * `resolveDependencyClosure` / `cacheMarketplacePlugin`）。
 *
 * - 闭包：`<name>@<marketplace>` 展开；跨市场依赖默认阻断，除非根市场
 *   manifest 的 `allowCrossMarketplaceDependenciesOn` 显式放行；
 *   环与缺失分别对应 cycle / missing 诊断码，不静默跳过；
 * - 缓存：源根目录经 activateDirectory（staging → rename，失败回滚旧缓存）
 *   激活到 `cache/<marketplace>/<name>/<version>/`；strict:false 且无
 *   plugin.json 时合成 `.claude-plugin/plugin.json`；
 * - 版本段取插件自身的 plugin.json version，缺失回退条目 version，
 *   再兜底 `0.0.0`（与 ZCode `resolveInstalledPluginVersion` 同序）。
 */

export async function resolveDependencyClosure(input: {
  storageRoot: string;
  allowCrossMarketplaces: ReadonlySet<string>;
  marketplace: string;
  name: string;
}): Promise<string[]> {
  const rootId = buildPluginId(input.name, input.marketplace);
  const closure: string[] = [];
  const visiting: string[] = [];
  const visited = new Set<string>();

  const walk = async (pluginId: string, requiredBy: string): Promise<void> => {
    const { name, marketplace } = parsePluginId(pluginId);
    if (
      marketplace !== input.marketplace &&
      !input.allowCrossMarketplaces.has(marketplace)
    ) {
      throw new Error(
        `Cross-marketplace dependency is blocked: ${pluginId} required by ${requiredBy}`,
      );
    }
    if (visiting.includes(pluginId)) {
      throw new Error(
        `Plugin dependency cycle: ${[...visiting, pluginId].join(" -> ")}`,
      );
    }
    if (visited.has(pluginId)) return;
    const manifest = await loadManifestFor(input.storageRoot, marketplace);
    if (!manifest) {
      throw new Error(`Marketplace not found for dependency: ${marketplace}`);
    }
    const entry = manifest.plugins.find((plugin) => plugin.name === name);
    if (!entry) {
      throw new Error(`Dependency not found: ${pluginId} required by ${requiredBy}`);
    }
    visiting.push(pluginId);
    for (const dependency of entry.dependencies ?? []) {
      const qualified = dependency.includes("@")
        ? dependency
        : buildPluginId(dependency, marketplace);
      await walk(qualified, pluginId);
    }
    visiting.pop();
    visited.add(pluginId);
    closure.push(pluginId);
  };

  await walk(rootId, rootId);
  return closure;
}

/** 插件根目录里真实 version 的解析（与 ZCode `resolveInstalledPluginVersion` 同序）。 */
export async function resolveInstalledPluginVersion(
  rootPath: string,
  entry: PluginMarketplaceEntry,
): Promise<string> {
  const loaded = await readPluginManifestFromRoot(rootPath, {
    name: entry.name,
    strict: entry.strict,
    raw: entry.raw,
  }).catch(() => null);
  if (loaded && loaded.manifest.version.trim().length > 0) {
    return loaded.manifest.version;
  }
  if (entry.version && entry.version.trim().length > 0) return entry.version;
  return DEFAULT_PLUGIN_VERSION;
}

/** strict:false 且无 plugin.json 时合成 `.claude-plugin/plugin.json`（与 ZCode 同规则）。 */
export async function ensureEntryManifest(
  entry: PluginMarketplaceEntry,
  target: string,
): Promise<void> {
  const loaded = await readPluginManifestFromRoot(target, {
    name: entry.name,
    strict: entry.strict,
    raw: entry.raw,
  }).catch(() => null);
  if (loaded?.manifestPath) return;
  if (entry.strict !== false) return;
  const manifestDir = join(target, ".claude-plugin");
  await mkdir(manifestDir, { recursive: true });
  await writeJsonToDir(manifestDir, "plugin.json", {
    ...(entry.raw as Record<string, unknown>),
    name: entry.name,
    version: entry.version ?? DEFAULT_PLUGIN_VERSION,
  });
}

/**
 * 把一个条目的 source 物化并激活到缓存目录，得到安装记录（移植 `cacheMarketplacePlugin`）。
 * 返回 rollback 供整批安装失败时回滚已激活目录。
 */
export async function cachePluginEntry(input: {
  storageRoot: string;
  entry: PluginMarketplaceEntry;
  marketplace: string;
  manifest: PluginMarketplaceManifest;
  scope: "user" | "workspace";
  existing: Map<string, InstalledPluginRecord>;
  fetchFn?: typeof fetch;
}): Promise<{ record: InstalledPluginRecord; rollback: () => Promise<void> }> {
  const marketplaceDir = getMarketplaceDir(input.storageRoot, input.marketplace);
  const resolved = await resolvePluginSourceRoot(input.entry, {
    storageRoot: input.storageRoot,
    marketplaceDir,
    manifest: input.manifest,
    fetchFn: input.fetchFn,
  });
  let activation: Awaited<ReturnType<typeof activateDirectory>> | undefined;
  let version = DEFAULT_PLUGIN_VERSION;
  let target = "";
  try {
    version = await resolveInstalledPluginVersion(resolved.path, input.entry);
    target = getPluginCacheDir(
      input.storageRoot,
      input.marketplace,
      input.entry.name,
      version,
    );
    if (resolve(resolved.path) !== resolve(target)) {
      activation = await activateDirectory({
        targetPath: target,
        sourcePath: resolved.path,
        prepare: async (stagedPath) => {
          await ensureEntryManifest(input.entry, stagedPath);
        },
      });
    } else {
      await ensureEntryManifest(input.entry, target);
    }
  } finally {
    await cleanupBestEffort(resolved.cleanup);
  }
  const now = new Date().toISOString();
  const previous = input.existing.get(buildPluginId(input.entry.name, input.marketplace));
  const record: InstalledPluginRecord = {
    id: buildPluginId(input.entry.name, input.marketplace),
    name: input.entry.name,
    marketplace: input.marketplace,
    version,
    installPath: target,
    installedAt: previous?.installedAt ?? now,
    updatedAt: now,
    scope: input.scope,
    ...(input.entry.dependencies
      ? { dependencies: input.entry.dependencies }
      : {}),
    ...(input.entry.source !== undefined ? { source: input.entry.source } : {}),
  };
  return {
    record,
    rollback: async () => {
      await activation?.rollback();
    },
  };
}
