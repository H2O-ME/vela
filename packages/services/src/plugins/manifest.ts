import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * 插件市场 manifest 解析（移植 ZCode
 * `apps/zcode-cli/packages/adapters/src/plugins/marketplace.ts` 的
 * `parseMarketplaceManifest` / `normalizeMarketplaceManifest` 子集）。
 *
 * 兼容纪律与 ZCode 一字不差：
 * - **宽松归一，不整份拒绝**：条目不是对象 / 名字为空 → 跳过该条；市场名
 *   不合规 → 整份返回 null（调用方保留旧快照并记刷新失败）；plugins 可以是
 *   数组，也可以是 `{ name: plugin }` 字典形状（第三方市场两种都有）。
 * - **保留 `raw`**：条目与顶层原始对象原样留存。ZCode 的存储层把 raw 写回
 *   `marketplaces/<id>/marketplace.json`，未知字段跨版本透传
 *   （比如 `featured`、商店 listing 都靠 raw 续命）；Vela 的 overview 投影
 *   只取其中的已知字段，但落盘仍写 raw，保证两端互读不丢字段。
 * - 依赖引用归一：裸名 / `name@market` / `{name, marketplace}` 对象 / 带版本
 *   范围的字符串（`name@^1.0`）统一成插件 id 形状。
 * - 商店 listing 字段（displayName/icon/author/homepage 等）按 ZCode 的
 *   `parseEntryStoreListing` 同表提取，全部可选；解析不到就省略键，
 *   UI 按降级矩阵处理（字母头像 / 隐藏区块），不伪造默认值。
 */

export const MARKETPLACE_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/;
export const PLUGIN_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/;
export const SOURCE_IDENTITY_PATTERN = /^[a-f0-9]{64}$/u;
export const MAX_MANIFEST_BYTES = 10 * 1024 * 1024;
export const DEFAULT_PLUGIN_VERSION = "0.0.0";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function readStringMap(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const map: Record<string, string> = {};
  for (const [locale, text] of Object.entries(value)) {
    if (typeof text === "string") map[locale] = text;
  }
  return Object.keys(map).length > 0 ? map : undefined;
}

function readStringListMap(
  value: unknown,
): Record<string, string[]> | undefined {
  if (!isRecord(value)) return undefined;
  const map: Record<string, string[]> = {};
  for (const [locale, list] of Object.entries(value)) {
    if (!Array.isArray(list)) continue;
    const items = list.filter(
      (item): item is string => typeof item === "string",
    );
    if (items.length > 0) map[locale] = items;
  }
  return Object.keys(map).length > 0 ? map : undefined;
}

/** author 字段兼容 string 与 {name,url}（条目与 plugin.json 共用此规则）。 */
export function normalizeAuthorValue(
  value: unknown,
): { name?: string; url?: string } | undefined {
  if (typeof value === "string") {
    const name = value.trim();
    return name.length > 0 ? { name } : undefined;
  }
  if (!isRecord(value)) return undefined;
  const name = typeof value.name === "string" ? value.name.trim() : "";
  const url = typeof value.url === "string" ? value.url.trim() : "";
  if (!name && !url) return undefined;
  return {
    ...(name ? { name } : {}),
    ...(url ? { url } : {}),
  };
}

/** 依赖引用归一成插件 id 形状；认不得返回 null（ZCode `normalizeDependencyRef`）。 */
export function normalizeDependencyRef(value: unknown): string | null {
  if (typeof value === "string") return value.replace(/@\^[^@]*$/u, "");
  if (!isRecord(value)) return null;
  const name = typeof value.name === "string" ? value.name.trim() : "";
  if (!name) return null;
  const marketplace =
    typeof value.marketplace === "string" ? value.marketplace.trim() : "";
  return marketplace ? `${name}@${marketplace}` : name;
}

/**
 * 商店展示信息（条目 listing）。字段表与 ZCode `parseEntryStoreListing` 同。
 * `regions` 只保留认识的 `cn` / `global` 并去重；未知值丢弃而不是报错——
 * 协议是 strict 的，透传未知区域会让整页解析失败。
 */
export interface PluginStoreListing {
  displayName?: string;
  displayNameI18n?: Record<string, string>;
  descriptionI18n?: Record<string, string>;
  description?: string;
  icon?: string;
  category?: string;
  homepage?: string;
  privacyPolicy?: string;
  termsOfService?: string;
  heroImage?: string;
  publisherType?: "official" | "community";
  author?: string;
  authorUrl?: string;
  examplePrompts?: string[];
  examplePromptsI18n?: Record<string, string[]>;
  requiresPaidPlan?: boolean;
  regions?: Array<"cn" | "global">;
}

const STORE_REGIONS = ["cn", "global"] as const;

export function parseEntryStoreListing(
  entry: Record<string, unknown>,
): PluginStoreListing | undefined {
  const listing: PluginStoreListing = {};
  if (entry.publisherType === "official" || entry.publisherType === "community") {
    listing.publisherType = entry.publisherType;
  }
  const displayName = optionalString(entry.displayName);
  if (displayName) listing.displayName = displayName;
  // 目录实际用 displayName_i18n / description_i18n（下划线）；驼峰写法一并认，
  // 两者同在时下划线优先（ZCode CDN 的真实形状）。
  const displayNameI18nCamel = readStringMap(entry.displayNameI18n);
  const displayNameI18n = readStringMap(entry.displayName_i18n) ?? displayNameI18nCamel;
  if (displayNameI18n) listing.displayNameI18n = displayNameI18n;
  const descriptionI18n = readStringMap(entry.description_i18n) ?? readStringMap(entry.descriptionI18n);
  if (descriptionI18n) listing.descriptionI18n = descriptionI18n;
  for (const key of [
    "icon",
    "category",
    "homepage",
    "privacyPolicy",
    "termsOfService",
    "heroImage",
  ] as const) {
    const value = optionalString(entry[key]);
    if (value) listing[key] = value;
  }
  const author = normalizeAuthorValue(entry.author);
  if (author?.name) listing.author = author.name;
  if (author?.url) listing.authorUrl = author.url;
  const examplePrompts = Array.isArray(entry.examplePrompts)
    ? entry.examplePrompts.filter(
        (item): item is string =>
          typeof item === "string" && item.trim().length > 0,
      )
    : undefined;
  if (examplePrompts && examplePrompts.length > 0) {
    listing.examplePrompts = examplePrompts;
  }
  const examplePromptsI18n =
    readStringListMap(entry.examplePrompts_i18n) ?? readStringListMap(entry.examplePromptsI18n);
  if (examplePromptsI18n) listing.examplePromptsI18n = examplePromptsI18n;
  // 付费提示只认显式布尔 true（字符串 "true"、1 一律按无套餐处理）。
  if (entry.requiresPaidPlan === true) listing.requiresPaidPlan = true;
  const rawRegions = entry.regions;
  if (Array.isArray(rawRegions)) {
    const regions = STORE_REGIONS.filter((region) => rawRegions.includes(region));
    if (regions.length > 0) listing.regions = [...regions];
  }
  return Object.keys(listing).length > 0 ? listing : undefined;
}

/** 目录条目里的扩展摘要（`extensionSummary`）：只认 engines.zcode 非空字符串。Vela 一期只透传展示，不参与安装门禁。 */
export interface PluginExtensionSummary {
  engines: { zcode: string };
  grants: string[];
}

export function parseEntryExtensionSummary(
  entry: Record<string, unknown>,
): PluginExtensionSummary | undefined {
  const summary = entry.extensionSummary;
  if (!isRecord(summary) || !isRecord(summary.engines)) return undefined;
  const range = summary.engines.zcode;
  if (typeof range !== "string" || range.trim().length === 0) return undefined;
  const grants = Array.isArray(summary.grants)
    ? summary.grants.filter(
        (grant): grant is string => typeof grant === "string",
      )
    : [];
  return { engines: { zcode: range }, grants };
}

/** 市场目录里的一条插件记录（归一后的视图；原始条目在 `raw`）。 */
export interface PluginMarketplaceEntry {
  name: string;
  category?: string;
  description?: string;
  version?: string;
  /** 目录声明的组件类型（含 "ui" 表示插件自带交互界面；展示用，不参与安装门禁）。 */
  componentTypes?: string[];
  /** 未归一的原始 source（字符串相对路径或对象），解析在安装时按 ZCode 路由表进行。 */
  source?: unknown;
  /** 内置 official 插件 seed 写入的缓存目录绝对路径（source="filesystem"/"sea" 时用）。 */
  cachePath?: string;
  dependencies?: string[];
  strict?: boolean;
  tags?: string[];
  listing?: PluginStoreListing;
  extensionSummary?: PluginExtensionSummary;
  raw: Record<string, unknown>;
}

export interface PluginMarketplaceManifest {
  name: string;
  description?: string;
  plugins: PluginMarketplaceEntry[];
  allowCrossMarketplaceDependenciesOn?: string[];
  pluginRoot?: string;
  featured?: string[];
  raw: Record<string, unknown>;
}

function normalizeManifestEntry(
  entry: Record<string, unknown>,
): PluginMarketplaceEntry | null {
  const name = typeof entry.name === "string" ? entry.name.trim() : "";
  if (name.length === 0) return null;
  const dependencies = Array.isArray(entry.dependencies)
    ? entry.dependencies
        .map(normalizeDependencyRef)
        .filter((item): item is string => item !== null)
    : undefined;
  const tags = Array.isArray(entry.tags)
    ? entry.tags.filter(
        (item): item is string => typeof item === "string",
      )
    : undefined;
  const listing = parseEntryStoreListing(entry);
  const extensionSummary = parseEntryExtensionSummary(entry);
  const componentTypes = Array.isArray(entry.componentTypes)
    ? entry.componentTypes.filter(
        (item): item is string =>
          typeof item === "string" && item.trim().length > 0,
      )
    : undefined;
  return {
    name,
    ...(componentTypes && componentTypes.length > 0 ? { componentTypes } : {}),
    ...(typeof entry.category === "string" ? { category: entry.category } : {}),
    ...(typeof entry.description === "string"
      ? { description: entry.description }
      : {}),
    ...(typeof entry.version === "string" ? { version: entry.version } : {}),
    ...(entry.source !== undefined ? { source: entry.source } : {}),
    ...(typeof entry.cachePath === "string" ? { cachePath: entry.cachePath } : {}),
    ...(dependencies ? { dependencies } : {}),
    ...(typeof entry.strict === "boolean" ? { strict: entry.strict } : {}),
    ...(tags ? { tags } : {}),
    ...(listing ? { listing } : {}),
    ...(extensionSummary ? { extensionSummary } : {}),
    raw: entry,
  };
}

/**
 * 把 arbitrary JSON 归一成市场 manifest；根对象非法或名字不合规返回 null。
 * 与 ZCode 同：条目按对象过滤后逐条归一，名字为空的条目被丢弃而不是炸整份。
 */
export function parseMarketplaceManifest(
  value: unknown,
): PluginMarketplaceManifest | null {
  if (!isRecord(value)) return null;
  const name = typeof value.name === "string" ? value.name.trim() : "";
  if (!MARKETPLACE_NAME_PATTERN.test(name)) return null;
  const metadata = isRecord(value.metadata) ? value.metadata : {};
  const rawPlugins = value.plugins;
  const pluginEntries = Array.isArray(rawPlugins)
    ? rawPlugins
    : isRecord(rawPlugins)
      ? Object.entries(rawPlugins).map(([pluginName, plugin]) =>
          isRecord(plugin)
            ? { name: pluginName, ...plugin }
            : { name: pluginName },
        )
      : [];
  const plugins = pluginEntries
    .filter(isRecord)
    .map(normalizeManifestEntry)
    .filter((entry): entry is PluginMarketplaceEntry => entry !== null);
  const allowCross = Array.isArray(value.allowCrossMarketplaceDependenciesOn)
    ? value.allowCrossMarketplaceDependenciesOn.filter(
        (item): item is string => typeof item === "string",
      )
    : undefined;
  const featured = Array.isArray(value.featured)
    ? value.featured.filter(
        (item): item is string =>
          typeof item === "string" && item.trim().length > 0,
      )
    : undefined;
  return {
    name,
    ...(typeof value.description === "string"
      ? { description: value.description }
      : typeof metadata.description === "string"
        ? { description: metadata.description }
        : {}),
    plugins,
    ...(allowCross ? { allowCrossMarketplaceDependenciesOn: allowCross } : {}),
    ...(typeof metadata.pluginRoot === "string"
      ? { pluginRoot: metadata.pluginRoot }
      : {}),
    ...(featured && featured.length > 0 ? { featured } : {}),
    raw: value,
  };
}

/** 文本 → manifest（10 MB 上限先于 JSON.parse）。非法 JSON / 上限越界抛错，交调用方保留旧快照。 */
export function parseManifestText(text: string): PluginMarketplaceManifest {
  if (Buffer.byteLength(text, "utf8") > MAX_MANIFEST_BYTES) {
    throw new Error("Marketplace manifest exceeds 10 MB limit");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (error) {
    throw new Error("Marketplace manifest is not valid JSON", { cause: error });
  }
  const manifest = parseMarketplaceManifest(parsed);
  if (!manifest) {
    throw new Error("Marketplace manifest is invalid (missing or invalid name)");
  }
  return manifest;
}

/** 在已落盘的目录里找 manifest：`.claude-plugin/marketplace.json` 优先，根目录 `marketplace.json` fallback（ZCode `findMarketplaceManifestPath`）。 */
export async function readMarketplaceManifestFromDir(dir: string): Promise<{
  manifest: PluginMarketplaceManifest;
  manifestPath: string;
}> {
  const candidates = [
    join(dir, ".claude-plugin", "marketplace.json"),
    join(dir, "marketplace.json"),
  ];
  let lastError: unknown;
  for (const candidate of candidates) {
    try {
      const text = await readFile(candidate, "utf-8");
      return { manifest: parseManifestText(text), manifestPath: candidate };
    } catch (error) {
      lastError = error;
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(`No marketplace.json found in ${dir}`);
}

/**
 * 插件自身的 manifest（`plugin.json`）读取结果。
 * 三个生态目录按优先级：`.zcode-plugin` > `.claude-plugin` > `.codex-plugin`
 * ——同一插件包在 ZCode / Claude / Codex 三端都可能带自己的目录，
 * ZCode 的顺序就是"原生优先、Claude 次之、Codex 兜底"，逐字沿用。
 */
export interface LoadedPluginManifest {
  manifest: Record<string, unknown> & { name: string; version: string };
  manifestPath?: string;
}

export const PLUGIN_MANIFEST_RELATIVE_PATHS = [
  join(".zcode-plugin", "plugin.json"),
  join(".claude-plugin", "plugin.json"),
  join(".codex-plugin", "plugin.json"),
] as const;

/** 从插件根目录读 plugin.json；文件存在但 JSON 非对象 / 名字不合规时抛错（与 ZCode `readPluginManifestFromRoot` 同）。 */
export async function readPluginManifestFromRoot(
  rootPath: string,
  entry?: { name: string; strict?: boolean; raw?: Record<string, unknown> },
): Promise<LoadedPluginManifest | null> {
  for (const relativePath of PLUGIN_MANIFEST_RELATIVE_PATHS) {
    const path = join(rootPath, relativePath);
    let text: string;
    try {
      text = await readFile(path, "utf-8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed)) {
      throw new Error("Plugin manifest must be a JSON object");
    }
    const name =
      typeof parsed.name === "string" ? parsed.name.trim() : "";
    if (!PLUGIN_NAME_PATTERN.test(name)) {
      throw new Error(`Invalid plugin name: ${name}`);
    }
    return {
      manifest: {
        ...parsed,
        name,
        version:
          typeof parsed.version === "string" ? parsed.version : DEFAULT_PLUGIN_VERSION,
      },
      manifestPath: path,
    };
  }
  // strict:false 的条目没有 plugin.json 文件，用目录条目合成 manifest（ZCode 同规则）。
  if (entry?.strict === false && entry.raw) {
    return { manifest: createManifestFromMarketplaceEntry(entry.raw) };
  }
  return null;
}

/** 合成 manifest 时剔除的目录层字段（ZCode `createManifestFromMarketplaceEntry`）。 */
const SYNTHETIC_MANIFEST_DROP_KEYS = [
  "source",
  "category",
  "tags",
  "strict",
  "displayName",
  "displayName_i18n",
  "description_i18n",
  "icon",
  "privacyPolicy",
  "termsOfService",
  "heroImage",
  "examplePrompts",
  "examplePrompts_i18n",
  "requiresPaidPlan",
  "regions",
  "extensionSummary",
] as const;

export function createManifestFromMarketplaceEntry(
  raw: Record<string, unknown>,
): Record<string, unknown> & { name: string; version: string } {
  const next: Record<string, unknown> = { ...raw };
  for (const key of SYNTHETIC_MANIFEST_DROP_KEYS) delete next[key];
  const name = typeof next.name === "string" ? next.name.trim() : "";
  return {
    ...next,
    name,
    version:
      typeof next.version === "string" ? next.version : DEFAULT_PLUGIN_VERSION,
  };
}

/** 字节流的 sha256（zip 源校验共用）。 */
export function sha256Hex(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}
