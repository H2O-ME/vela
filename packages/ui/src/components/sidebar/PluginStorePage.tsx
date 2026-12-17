/**
 * 插件市场整页（移植 ZCode `settings/PluginStorePage.tsx` 三视图骨架）。
 *
 * 与 ZCode 的差异（Vela 一期据实裁剪，偏离见 docs/zcode-deviations.md #25）：
 * - 无登录区域（regions 不过滤）、无 OAuth 营销跳转、无 plugin-ui surfaces、
 *   无遥测、无「试用」示例提示词（未安装条目没有运行时 describe 可拉，
 *   详情组件清单只展示已安装枚举，未安装显示空态说明）；
 * - 官方市场不可移除（移除后启动会被重新播种，删了又回来只会困惑）；
 * - 管理视图即已安装列表（启停/更新/卸载），不另开设置分区。
 *
 * 数据所有权仍是 Host 的 IPluginsService：本页只读 overview 派生视图，
 * 所有写走既有 mutations，返回新 overview 后整页重渲染（不发第二次 getOverview）。
 */
import { useEffect } from "react";
import type {
  AvailablePluginSummary,
  InstalledPluginSummary,
  PluginMarketplaceSummary,
  PluginsOverviewResult,
} from "@vela/shared";
import { cn } from "../../lib/cn.js";
import { t } from "../../i18n/messages.js";

export type PluginStoreView = "store" | "detail" | "manage";
export type PluginStoreSegment = "public" | "community" | "personal";

/** 商店条目视图模型：目录条目 + 已安装记录按 id join（与 ZCode buildStoreItems 同分工）。 */
export interface StorePluginItem {
  id: string;
  name: string;
  marketplace: string;
  installed: boolean;
  orphaned: boolean;
  summary?: AvailablePluginSummary;
  info?: InstalledPluginSummary;
  displayName: string;
  description?: string;
  category?: string;
  version?: string;
  listing?: AvailablePluginSummary["listing"];
}

/**
 * 公开分段的市场白名单（照 ZCode `PUBLIC_STORE_MARKETPLACE_IDS`）：只有
 * zcode-plugins-official 的条目算公开/社区，claude 官方与 vela 示例市场
 * 的条目一律落个人分段。这是刻意的生态对齐——公开分段是 ZCode 编辑部
 * 目录，Vela 借看同一份 CDN 时语义也必须一致，不能在 UI 里另造三分法。
 */
export const PUBLIC_STORE_MARKETPLACE_IDS = new Set<string>([
  "zcode-plugins-official",
]);

/**
 * 播种/默认市场（不可移除）——与公开分段白名单是两个集合：公开分段只看
 * zcode 官方，默认播种三项都不可移除（移除后启动会被重新播种，删了又
 * 回来只会困惑）。市场源排序也用这个集合的顺序置顶。
 */
export const SEEDED_MARKETPLACE_IDS = new Set<string>([
  "zcode-plugins-official",
  "claude-plugins-official",
  "vela-plugins",
]);

export function isPublicStoreMarketplaceId(marketplace: string): boolean {
  return PUBLIC_STORE_MARKETPLACE_IDS.has(marketplace);
}

export function resolvePluginStoreSegment(item: StorePluginItem): PluginStoreSegment {
  if (!isPublicStoreMarketplaceId(item.marketplace)) return "personal";
  return item.listing?.publisherType === "community" ? "community" : "public";
}

/** Vela 界面只有简体中文：本地化解析的 locale 写死 zh-CN（与 messages.ts 同前提）。 */
export const STORE_LOCALE = "zh-CN";

/**
 * 本地化文本解析（照 ZCode shared `resolveLocalizedText`）：精确 locale →
 * 同语言前缀 → 基础文本。目录里的中文名/描述靠这个进 UI。
 */
export function resolveLocalizedText(
  base: string | undefined,
  i18n: Record<string, string> | undefined,
): string | undefined {
  if (i18n) {
    const exact = i18n[STORE_LOCALE];
    if (exact) return exact;
    const language = STORE_LOCALE.split("-")[0];
    if (language) {
      const match = Object.entries(i18n).find(([key]) => key.split("-")[0] === language);
      if (match?.[1]) return match[1];
    }
  }
  return base;
}

/**
 * 展示名（照 ZCode `resolvePluginDisplayName`）：本地化 displayName 优先，
 * 其次基础 displayName，最后把 slug 格式化成可读标题（如 pdfcraft →
 * Pdfcraft）。旧版直接回退裸 name 是英文名露出的问题根源之一。
 */
export function resolveItemDisplayName(
  item: Pick<StorePluginItem, "name" | "listing">,
): string {
  return (
    resolveLocalizedText(
      item.listing?.displayName,
      item.listing?.displayNameI18n,
    ) ?? formatCanonicalPluginName(item.name)
  );
}

const CANONICAL_NAME_ACRONYMS: Record<string, string> = {
  mcp: "MCP",
  api: "API",
  ui: "UI",
  ai: "AI",
  pdf: "PDF",
  sql: "SQL",
  git: "Git",
};

export function formatCanonicalPluginName(name: string): string {
  return name
    .trim()
    .split(/[-_]+/u)
    .filter(Boolean)
    .map(
      (part) =>
        CANONICAL_NAME_ACRONYMS[part.toLowerCase()] ??
        `${part.charAt(0).toLocaleUpperCase(STORE_LOCALE)}${part.slice(1)}`,
    )
    .join(" ");
}

/**
 * 是否 UI 插件（照 ZCode `isUiPluginItem`）：已安装时看已安装清单的组件
 * 类型（目录宣传会被改版漂移），未安装看目录 componentTypes 是否含 "ui"。
 * Vela 无 uiSurfaces 运行时投影，统一收敛到 componentTypes 这一份结构化数据。
 */
export function isUiPluginItem(item: StorePluginItem): boolean {
  if (item.info?.componentTypes?.length) {
    return item.info.componentTypes.includes("ui");
  }
  return Boolean(item.summary?.componentTypes?.includes("ui"));
}

/** 分类归一（照 ZCode `resolvePluginStoreCategory`）：guides 并入 utilities，空白归未分类。 */
export function resolvePluginStoreCategory(category: string | undefined): string | undefined {
  const normalized = category?.trim();
  return normalized === "guides" ? "utilities" : normalized || undefined;
}

/** 已知分类的展示次序（照 ZCode `PLUGIN_STORE_CATEGORY_ORDER`）；其余分类按名排，"other" 最后。 */
export const PLUGIN_STORE_CATEGORY_ORDER = [
  "productivity",
  "developer-tools",
  "utilities",
  "finance",
  "legal",
  "template",
] as const;

const DOCUMENT_PLUGIN_IDS = new Set(
  ["pdf", "presentations", "spreadsheets", "documents"].map(
    (name) => `${name}@zcode-plugins-official`,
  ),
);

/** 文档类官方插件在类内优先（照 ZCode `compareDocumentPluginPriority`，完整 ID 限定）。 */
export function compareDocumentPluginPriority(leftId: string, rightId: string): number {
  const leftRank = DOCUMENT_PLUGIN_IDS.has(leftId)
    ? [...DOCUMENT_PLUGIN_IDS].findIndex((id) => id === leftId)
    : Number.MAX_SAFE_INTEGER;
  const rightRank = DOCUMENT_PLUGIN_IDS.has(rightId)
    ? [...DOCUMENT_PLUGIN_IDS].findIndex((id) => id === rightId)
    : Number.MAX_SAFE_INTEGER;
  return leftRank - rightRank;
}

function compareStoreCategories(left: string, right: string): number {
  if (left === right) return 0;
  const fallback = "other";
  if (left === fallback) return 1;
  if (right === fallback) return -1;
  const order = PLUGIN_STORE_CATEGORY_ORDER as readonly string[];
  const a = order.indexOf(left);
  const b = order.indexOf(right);
  if (a !== -1 && b !== -1) return a - b;
  if (a !== -1) return -1;
  if (b !== -1) return 1;
  return left < right ? -1 : 1;
}

/**
 * 公开/社区分段的条目排序（照 ZCode `sortPluginStoreEntries` 的展示序：
 * 分类序 → 类内文档插件优先 → 本地化展示名 → 原始序兜底）。
 * 供分类分组与搜索结果共用，排序键全部来自 Host 结构化字段。
 */
export function sortStoreItemsByCategory(items: readonly StorePluginItem[]): StorePluginItem[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((left, right) => {
      const leftCategory = resolvePluginStoreCategory(left.item.category) ?? "other";
      const rightCategory = resolvePluginStoreCategory(right.item.category) ?? "other";
      return (
        compareStoreCategories(leftCategory, rightCategory) ||
        compareDocumentPluginPriority(left.item.id, right.item.id) ||
        left.item.displayName.localeCompare(right.item.displayName, STORE_LOCALE) ||
        left.index - right.index
      );
    })
    .map(({ item }) => item);
}

export function parsePluginRef(id: string): { name: string; marketplace: string } {
  const at = id.lastIndexOf("@");
  if (at <= 0 || at === id.length - 1) return { name: id, marketplace: "" };
  return { name: id.slice(0, at), marketplace: id.slice(at + 1) };
}

export function buildStoreItems(
  overview: PluginsOverviewResult,
): StorePluginItem[] {
  const infoById = new Map(overview.installedPlugins.map((p) => [p.id, p]));
  const items = new Map<string, StorePluginItem>();
  for (const summary of overview.availablePlugins) {
    const info = infoById.get(summary.id);
    const listing = summary.listing;
    const item: StorePluginItem = {
      id: summary.id,
      name: summary.name,
      marketplace: summary.marketplace,
      installed: summary.installed || info !== undefined,
      orphaned: false,
      summary,
      info,
      // 展示名/描述先占位为裸名与基础文本，下面统一用本地化解析覆盖，
      // 避免「有中文目录却显示英文 slug」。
      displayName: summary.name,
      description: summary.description ?? listing?.description,
      category: listing?.category,
      version: summary.version,
      listing,
    };
    item.displayName = resolveItemDisplayName(item);
    item.description = resolveLocalizedText(
      summary.description ?? listing?.description,
      listing?.descriptionI18n,
    );
    items.set(summary.id, item);
  }
  // 市场目录缺失的已安装插件（移除市场后的遗留安装）也要可见可管理。
  for (const info of overview.installedPlugins) {
    if (items.has(info.id)) continue;
    items.set(info.id, {
      id: info.id,
      name: info.name,
      marketplace: info.marketplace,
      installed: true,
      orphaned: info.orphaned ?? true,
      info,
      displayName: info.name,
      description: info.description,
      version: info.version,
    });
  }
  return [...items.values()];
}

export function isRemovableMarketplace(marketplace: PluginMarketplaceSummary): boolean {
  // 播种市场不可移除：移除后启动会被重新播种，删了又回来只会困惑。
  return !SEEDED_MARKETPLACE_IDS.has(marketplace.id);
}

export function sortMarketplaceSources(
  marketplaces: readonly PluginMarketplaceSummary[],
): PluginMarketplaceSummary[] {
  const officialRank = new Map(
    [...SEEDED_MARKETPLACE_IDS].map((id, index) => [id, index]),
  );
  return [...marketplaces].sort((left, right) => {
    const leftRank = officialRank.get(left.id);
    const rightRank = officialRank.get(right.id);
    if (leftRank !== undefined || rightRank !== undefined) {
      if (leftRank === undefined) return 1;
      if (rightRank === undefined) return -1;
      return leftRank - rightRank;
    }
    const leftAt = left.lastUpdated ?? "";
    const rightAt = right.lastUpdated ?? "";
    if (leftAt !== rightAt) return rightAt.localeCompare(leftAt);
    return left.name.localeCompare(right.name);
  });
}

export function formatSourceTime(value: string): string {
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) return value;
  return time.toLocaleString();
}

export function itemMatchesQuery(item: StorePluginItem, keyword: string): boolean {
  if (!keyword) return true;
  // 搜索面与 ZCode storeItemMatches 同口径：裸名 id 与全部本地化名都进检索，
  // 用户用中文名或英文 slug 都能命中。
  const haystack = [
    item.name,
    item.id,
    item.marketplace,
    item.displayName,
    item.listing?.displayName ?? "",
    ...Object.values(item.listing?.displayNameI18n ?? {}),
    ...Object.values(item.listing?.descriptionI18n ?? {}),
    item.description ?? "",
    item.category ?? "",
    item.listing?.author ?? "",
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(keyword);
}

/** 详情页可更新判定：已安装、来源未失效、市场上有更新版本（Host 的 updateAvailable）。 */
export function canUpdateItem(item: StorePluginItem | null | undefined): boolean {
  return Boolean(item?.installed && !item.orphaned && item.summary?.updateAvailable);
}

/** 某个条目是否有可装更新（等价 canUpdateItem，语义更直白地供管理页用）。 */
export function hasInstallableUpdate(item: StorePluginItem | undefined): boolean {
  return canUpdateItem(item);
}

export type PluginStoreActions = {
  onOpenDetail(pluginId: string): void;
  onInstall(item: StorePluginItem): void;
  onUpdate(item: StorePluginItem): void;
  onUninstall(item: StorePluginItem): void;
  onSetEnabled(item: StorePluginItem, enabled: boolean): void;
  isBusy(pluginId: string): boolean;
  isToggling(pluginId: string): boolean;
};

/** 卸载确认文案的纯文本拼接（详情页与卡片菜单共用同一确认框）。 */
export function uninstallConfirmBody(item: StorePluginItem | undefined): string {
  return t("plugins.uninstallConfirmBody", {
    name: item?.displayName ?? "",
  });
}

export function useEscapeToBack(
  active: boolean,
  onEscape: () => void,
): void {
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (event.isComposing) return;
      event.preventDefault();
      onEscape();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [active, onEscape]);
}

export { cn };
