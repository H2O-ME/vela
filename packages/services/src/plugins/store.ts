import { randomUUID } from "node:crypto";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { updateJsonObjectFile } from "../skills/state-file.js";
import { isRecord } from "./manifest.js";

/**
 * 插件存储层（目录 `<userData>/plugins/`；布局照 ZCode 的 `~/.zcode/cli/plugins/`，
 * 但**不与 ZCode 共用同一目录**——用户拍板，Vela 的状态落自己的存储根）。
 *
 * 兼容 ZCode 生态只在格式层：
 *   known_marketplaces.json  { version: 1, marketplaces: KnownMarketplaceRecord[] }
 *   installed_plugins.json   { version: 1, plugins: InstalledPluginRecord[] }
 *   config.json.enabledPlugins
 * 三份权威文件的名字与 JSON 形状、marketplaces/cache/data 子目录布局与
 * ZCode 完全一致，因此同一份市场仓库（.claude-plugin/marketplace.json）
 * 在两边都能添加、安装、更新、卸载，不存在"为 Vela 改过的格式"。Vela 只写
 * 自己的目录，ZCode 只写它自己的目录（见 app-paths 的 pluginsDir 说明）。
 *
 * 形状逐字对齐 ZCode adapters 的 `KnownMarketplaceRecord` /
 * `InstalledPluginRecord`（见插件市场契约的 overview 投影）。
 *
 * 写入纪律（与 ZCode 同结论，骨架简化）：
 * - JSON 文件一律走 `updateJsonObjectFile`（写前重读 + 临时文件 rename +
 *   Windows EPERM 退避），文件损坏抛错不覆盖（skills 已经踩过这个坑）；
 * - 目录型状态（市场快照、插件缓存）先落 staging 目录，整体 rename 到位，
 *   失败整体回滚到旧目录——ZCode 的 transactionId 跨进程协调是为 CLI 与
 *   桌面双写者存在的，Vela 只有一个 Host 写者，砍掉代际标记、保留回滚骨架；
 * - `installed_plugins.json` 同时接受 ZCode 的字典形状
 *   （Claude Code 旧格式 `{ "name@market": [ {installPath,...} ] }`），
 *   读时归一成数组，写时统一写数组形状。
 */

export const KNOWN_MARKETPLACES_FILE = "known_marketplaces.json";
export const INSTALLED_PLUGINS_FILE = "installed_plugins.json";
export const MARKETPLACE_MANIFEST_FILE = "marketplace.json";
export const PLUGIN_STAGING_PREFIX = ".stage-";

// ── 记录形状（与 ZCode 逐字同字段；多余字段读时丢弃、写时不回写） ──

export interface MarketplaceSourceRecord {
  source: string;
  url?: string;
  repo?: string;
  ref?: string;
  path?: string;
  headers?: Record<string, string>;
  sparsePaths?: string[];
  package?: string;
  hostPattern?: string;
  pathPattern?: string;
}

export interface MarketplaceRefreshFailureRecord {
  code: string;
  failedAt: string;
  message: string;
}

export interface KnownMarketplaceRecord {
  id: string;
  source: MarketplaceSourceRecord;
  name: string;
  description?: string;
  addedAt: string;
  lastUpdated?: string;
  lastRefreshFailure?: MarketplaceRefreshFailureRecord;
  pluginCount: number;
}

export type PluginInstalledScope = "user" | "workspace";

export interface InstalledPluginRecord {
  id: string;
  name: string;
  marketplace: string;
  version: string;
  installPath: string;
  installedAt: string;
  updatedAt?: string;
  scope: PluginInstalledScope;
  dependencies?: string[];
  source?: unknown;
}

export interface PluginStorePaths {
  /** 存储根：`<userData>/plugins`（布局同 ZCode 的 `~/.zcode/cli/plugins`，目录不共用）。 */
  root: string;
  knownMarketplacesFile: string;
  installedPluginsFile: string;
}

export function resolvePluginStorePaths(pluginsDir: string): PluginStorePaths {
  return {
    root: pluginsDir,
    knownMarketplacesFile: join(pluginsDir, KNOWN_MARKETPLACES_FILE),
    installedPluginsFile: join(pluginsDir, INSTALLED_PLUGINS_FILE),
  };
}

/** 插件 id → 磁盘安全段（ZCode `sanitizePluginId`）。 */
export function sanitizePluginId(pluginId: string): string {
  return pluginId.replace(/[^a-zA-Z0-9_.@-]/g, "-");
}

/** `<name>@<marketplace>` 拆分（最后一个 @ 为界，与 ZCode `parsePluginId` 同）。 */
export function parsePluginId(pluginId: string): { name: string; marketplace: string } {
  const at = pluginId.lastIndexOf("@");
  if (at <= 0 || at === pluginId.length - 1) {
    throw new Error(`Plugin id must use <name>@<marketplace>: ${pluginId}`);
  }
  return {
    name: pluginId.slice(0, at),
    marketplace: pluginId.slice(at + 1),
  };
}

export function buildPluginId(name: string, marketplace: string): string {
  return `${name}@${marketplace}`;
}

/** 市场快照目录：`marketplaces/<sanitized-id>/`（manifest 落盘点）。 */
export function getMarketplaceDir(storageRoot: string, marketplace: string): string {
  return join(storageRoot, "marketplaces", sanitizePluginId(marketplace));
}

export function getMarketplaceManifestPath(
  storageRoot: string,
  marketplace: string,
): string {
  return join(getMarketplaceDir(storageRoot, marketplace), MARKETPLACE_MANIFEST_FILE);
}

/** 插件缓存目录：`cache/<marketplace>/<name>/<version>/`。 */
export function getPluginCacheDir(
  storageRoot: string,
  marketplace: string,
  name: string,
  version: string,
): string {
  return join(
    storageRoot,
    "cache",
    sanitizePluginId(marketplace),
    sanitizePluginId(name),
    sanitizePluginId(version),
  );
}

/** 插件数据目录：`data/<plugin-id>/`（per-plugin 持久数据，卸载时一并删除）。 */
export function getPluginDataDir(storageRoot: string, pluginId: string): string {
  return join(storageRoot, "data", sanitizePluginId(pluginId));
}

// ── helpers 移植（ZCode helpers.ts 的 resolveInside 逐行同实现） ──

export function resolveInside(rootPath: string, rawPath: string): string | null {
  if (isAbsolute(rawPath)) return null;
  const resolved = resolve(rootPath, rawPath);
  const rel = relative(rootPath, resolved);
  if (rel === "" || (!rel.startsWith("..") && !rel.includes(`..${sep}`))) return resolved;
  return null;
}

export async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

export async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

export async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

// ── 通用 JSON 读写（只读路径容忍缺失/损坏：返回 undefined 交调用方降级） ──

async function readJsonFileOrUndefined(path: string): Promise<unknown> {
  try {
    const text = await readFile(path, "utf-8");
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

async function writeJsonFile(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tempPath = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(tempPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    await rename(tempPath, path);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function asScope(value: unknown): PluginInstalledScope {
  return value === "project" || value === "local" || value === "workspace"
    ? "workspace"
    : "user";
}

// ── known_marketplaces.json ──

function isKnownMarketplaceRecord(value: unknown): value is KnownMarketplaceRecord {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    typeof value.pluginCount === "number" &&
    isRecord(value.source)
  );
}

/** 同步读已知市场（热路径用，缺失/损坏按空列表，绝不抛——列表页不能因一份坏文件白屏）。 */
export async function loadKnownMarketplaces(
  paths: PluginStorePaths,
): Promise<KnownMarketplaceRecord[]> {
  const parsed = await readJsonFileOrUndefined(paths.knownMarketplacesFile);
  if (!isRecord(parsed)) return [];
  const value = parsed.marketplaces;
  if (Array.isArray(value)) return value.filter(isKnownMarketplaceRecord);
  if (isRecord(value)) return Object.values(value).filter(isKnownMarketplaceRecord);
  return [];
}

export async function saveKnownMarketplaces(
  paths: PluginStorePaths,
  marketplaces: KnownMarketplaceRecord[],
): Promise<void> {
  await updateJsonObjectFile(paths.knownMarketplacesFile, (current) => ({
    ...current,
    version: 1,
    marketplaces,
  }));
}

export async function upsertKnownMarketplace(
  paths: PluginStorePaths,
  record: KnownMarketplaceRecord,
): Promise<KnownMarketplaceRecord[]> {
  const known = await loadKnownMarketplaces(paths);
  const index = known.findIndex((item) => item.id === record.id);
  const next =
    index >= 0 ? known.map((item, i) => (i === index ? record : item)) : [...known, record];
  await saveKnownMarketplaces(paths, next);
  return next;
}

export async function removeKnownMarketplace(
  paths: PluginStorePaths,
  marketplaceId: string,
): Promise<KnownMarketplaceRecord[]> {
  const known = await loadKnownMarketplaces(paths);
  const next = known.filter((item) => item.id !== marketplaceId);
  await saveKnownMarketplaces(paths, next);
  return next;
}

export async function recordMarketplaceRefreshFailure(
  paths: PluginStorePaths,
  marketplaceId: string,
  failure: MarketplaceRefreshFailureRecord,
): Promise<void> {
  const known = await loadKnownMarketplaces(paths);
  const next = known.map((item) =>
    item.id === marketplaceId ? { ...item, lastRefreshFailure: failure } : item,
  );
  await saveKnownMarketplaces(paths, next);
}

// ── installed_plugins.json ──

function isInstalledPluginRecord(value: unknown): value is InstalledPluginRecord {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    typeof value.marketplace === "string" &&
    typeof value.installPath === "string"
  );
}

/** Claude Code 字典形状（`{ "name@market": [{installPath,...}] }`）归一成记录数组（ZCode 同逻辑）。 */
function normalizeInstalledFromMap(
  raw: Record<string, unknown>,
): InstalledPluginRecord[] {
  const records: InstalledPluginRecord[] = [];
  for (const [pluginId, entry] of Object.entries(raw)) {
    const items = Array.isArray(entry) ? entry : [entry];
    for (const item of items) {
      if (!isRecord(item)) continue;
      const installPath = asString(item.installPath);
      if (!installPath) continue;
      let parsed: { name: string; marketplace: string };
      try {
        parsed = parsePluginId(pluginId);
      } catch {
        continue;
      }
      records.push({
        id: pluginId,
        name: parsed.name,
        marketplace: parsed.marketplace,
        version: asString(item.version) ?? "0.0.0",
        installPath,
        installedAt: asString(item.installedAt) ?? new Date(0).toISOString(),
        ...(asString(item.lastUpdated) ? { updatedAt: item.lastUpdated as string } : {}),
        scope: asScope(item.scope),
      });
    }
  }
  return records;
}

export function normalizeInstalledPluginsState(
  value: unknown,
): InstalledPluginRecord[] {
  if (!isRecord(value)) return [];
  const raw = value.plugins;
  if (isRecord(raw)) return normalizeInstalledFromMap(raw);
  if (Array.isArray(raw)) return raw.filter(isInstalledPluginRecord);
  return [];
}

export async function loadInstalledPlugins(
  paths: PluginStorePaths,
): Promise<InstalledPluginRecord[]> {
  return normalizeInstalledPluginsState(
    await readJsonFileOrUndefined(paths.installedPluginsFile),
  );
}

export async function saveInstalledPlugins(
  paths: PluginStorePaths,
  plugins: InstalledPluginRecord[],
): Promise<void> {
  await updateJsonObjectFile(paths.installedPluginsFile, () => ({
    version: 1,
    plugins,
  }));
}

/** 安装记录对应的插件根：记录没有 installPath 时按缓存目录规则推出（与 ZCode `installedPluginPath` 同）。 */
export function installedPluginPath(
  storageRoot: string,
  record: InstalledPluginRecord,
): string {
  return (
    record.installPath ||
    getPluginCacheDir(storageRoot, record.marketplace, record.name, record.version)
  );
}

// ── config.json 的 enabledPlugins（插件启用态的权威落盘） ──

export type EnabledPluginsMap = Record<string, boolean>;

/** 读启用态：文件损坏按空映射（与 skills 启停同一分工——读降级、写报错）。 */
export async function loadEnabledPlugins(
  cliConfigFile: string,
): Promise<EnabledPluginsMap> {
  const parsed = await readJsonFileOrUndefined(cliConfigFile);
  if (!isRecord(parsed) || !isRecord(parsed.enabledPlugins)) return {};
  const result: EnabledPluginsMap = {};
  for (const [id, enabled] of Object.entries(parsed.enabledPlugins)) {
    if (typeof enabled === "boolean") result[id] = enabled;
  }
  return result;
}

/** 写一位启用态：只改 enabledPlugins 一个键（updateJsonObjectFile 写前重读，不冲别人的字段）。 */
export async function setPluginEnabledState(
  cliConfigFile: string,
  pluginId: string,
  enabled: boolean,
): Promise<void> {
  await updateJsonObjectFile(cliConfigFile, (current) => {
    const enabledPlugins = isRecord(current.enabledPlugins)
      ? { ...current.enabledPlugins }
      : {};
    if (enabled) {
      enabledPlugins[pluginId] = true;
    } else {
      enabledPlugins[pluginId] = false;
    }
    if (Object.keys(enabledPlugins).length > 0) {
      current.enabledPlugins = enabledPlugins;
    } else {
      delete current.enabledPlugins;
    }
    return current;
  });
}

// ── 目录原子激活（单写者骨架：staging → rename → 失败回滚 backup） ──

export interface DirectoryActivation {
  finalize(): Promise<void>;
  rollback(): Promise<void>;
}

/**
 * 把 source 目录（或 prepare 生成的目录）激活到 target：先整目录拷到同盘 staging，
 * 再把旧 target 挪到 backup、staging rename 到位；失败回滚 backup。
 *
 * 没有 sourcePath 时 target 是全新目录，内容由 prepare 写入 staging
 * （URL 市场只存 manifest.json 的场景）。
 */
export async function activateDirectory(
  input: {
    targetPath: string;
    sourcePath?: string;
    prepare?: (stagedPath: string) => Promise<void>;
  },
): Promise<DirectoryActivation> {
  const parent = dirname(input.targetPath);
  const name = basename(input.targetPath);
  await mkdir(parent, { recursive: true });
  const stagingContainer = await mkdtemp(join(parent, `.${name}.stage-`));
  const stagedPath = join(stagingContainer, "content");
  const backupPath = join(parent, `.${name}.backup`);
  let targetMoved = false;
  let committed = false;
  try {
    if (input.sourcePath) {
      await cp(input.sourcePath, stagedPath, { force: true, recursive: true });
    } else {
      await mkdir(stagedPath, { recursive: true });
    }
    await input.prepare?.(stagedPath);

    const hadTarget = await pathExists(input.targetPath);
    if (hadTarget) {
      await rm(backupPath, { force: true, recursive: true }).catch(() => undefined);
      await rename(input.targetPath, backupPath);
      targetMoved = true;
    }
    try {
      await rename(stagedPath, input.targetPath);
      committed = true;
    } catch (error) {
      if (targetMoved) {
        await rename(backupPath, input.targetPath).catch(() => undefined);
        targetMoved = false;
      }
      throw error;
    }
    await rm(stagingContainer, { force: true, recursive: true }).catch(() => undefined);

    let settled = false;
    return {
      async finalize() {
        if (settled) return;
        settled = true;
        if (targetMoved) {
          await rm(backupPath, { force: true, recursive: true }).catch(() => undefined);
        }
      },
      async rollback() {
        if (settled) return;
        settled = true;
        await rm(input.targetPath, { force: true, recursive: true }).catch(() => undefined);
        if (targetMoved) {
          await rename(backupPath, input.targetPath).catch(() => undefined);
        }
      },
    };
  } finally {
    if (!committed) {
      await rm(stagingContainer, { force: true, recursive: true }).catch(() => undefined);
    }
  }
}

/** 写一份 JSON 到已存在的目录（市场 manifest 落盘用，走 writeTextFile 原子路径）。 */
export async function writeJsonToDir(
  dir: string,
  fileName: string,
  value: unknown,
): Promise<void> {
  await writeJsonFile(join(dir, fileName), value);
}

/** 读市场快照 manifest 文本（不存在返回 null，调用方决定是补刷新还是报错）。 */
export async function readMarketplaceSnapshotText(
  storageRoot: string,
  marketplace: string,
): Promise<string | null> {
  try {
    return await readFile(getMarketplaceManifestPath(storageRoot, marketplace), "utf-8");
  } catch {
    return null;
  }
}
