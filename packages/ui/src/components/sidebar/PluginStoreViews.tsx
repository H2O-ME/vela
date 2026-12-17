/**
 * 插件市场列表视图（照 ZCode PluginStoreListView：segment pills + 搜索同行、
 * 应用插件专区、public 的 Featured/分类分组、personal 的按市场分组、
 * 2 列 CardGrid、CollapsibleCardGroup 默认展开收起至 6）。
 * 卡片与详情分别在 PluginStoreCard.tsx / PluginStoreDetailView.tsx。
 *
 * 无登录区域过滤：listing.regions 只透传不据此隐藏（Vela 无 OAuth）。
 * 应用插件专区按目录 componentTypes 含 "ui" 判定（Host 结构化投影）；
 * 专区内不做推荐位排序，目录序即展示序。
 */
import { useState, type ReactNode } from "react";
import { Search, X } from "lucide-react";
import { cn } from "../../lib/cn.js";
import { t, type MessageId } from "../../i18n/messages.js";
import {
  isPublicStoreMarketplaceId,
  isUiPluginItem,
  itemMatchesQuery,
  resolvePluginStoreCategory,
  resolvePluginStoreSegment,
  sortStoreItemsByCategory,
  type PluginStoreActions,
  type PluginStoreSegment,
  type StorePluginItem,
} from "./PluginStorePage.js";
import { PluginStoreAvatar, PluginStoreCard } from "./PluginStoreCard.js";
const CATEGORY_VISIBLE_LIMIT = 6;

export const KNOWN_CATEGORY_LABEL_KEYS: Record<string, MessageId> = {
  "developer-tools": "plugins.category.developerTools",
  productivity: "plugins.category.productivity",
  utilities: "plugins.category.utilities",
  legal: "plugins.category.legal",
  template: "plugins.category.template",
  finance: "plugins.category.finance",
  other: "plugins.category.other",
};

export const FALLBACK_CATEGORY = "other";

function SegmentPill({
  active,
  label,
  onClick,
  testId,
}: {
  active: boolean;
  label: string;
  onClick(): void;
  testId: string;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-pressed={active}
      className={cn(
        "rounded-full px-3 py-1 text-ui-base font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused",
        active
          ? "bg-selected text-foreground"
          : "text-foreground-subtle hover:bg-hover hover:text-foreground",
      )}
      onClick={onClick}
    >
      {label}
    </button>
  );
}

function StoreSection({
  title,
  children,
  className,
}: {
  title: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={className}>
      <div className="px-2 pb-2">
        <h2 className="text-ui-lg font-medium text-foreground">{title}</h2>
      </div>
      <div aria-hidden="true" className="h-px bg-surface" />
      <div className="mt-2">{children}</div>
    </section>
  );
}

function CardGrid({
  items,
  actions,
}: {
  items: StorePluginItem[];
  actions: PluginStoreActions;
}) {
  return (
    <div className="@container/plugin-store grid gap-x-6 gap-y-1 @min-[40rem]/plugin-store:grid-cols-2">
      {items.map((item) => (
        <PluginStoreCard key={item.id} item={item} actions={actions} />
      ))}
    </div>
  );
}

function CollapsibleCardGroup({
  groupKey,
  items,
  expanded,
  onToggle,
  actions,
}: {
  groupKey: string;
  items: StorePluginItem[];
  expanded: boolean;
  onToggle(key: string): void;
  actions: PluginStoreActions;
}) {
  const visible = expanded ? items : items.slice(0, CATEGORY_VISIBLE_LIMIT);
  const hidden = expanded ? [] : items.slice(CATEGORY_VISIBLE_LIMIT);
  const hiddenNames = hidden.slice(0, 2).map((item) => item.displayName);
  return (
    <div>
      <CardGrid items={visible} actions={actions} />
      {hidden.length > 0 ? (
        <button
          type="button"
          data-testid="plugin-store-group-toggle"
          data-group-key={groupKey}
          className="mt-2 flex w-full min-w-0 items-center gap-2 rounded-xl px-2 py-2 text-left text-ui-base text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
          onClick={() => onToggle(groupKey)}
        >
          <span className="flex shrink-0 items-center gap-1.5" aria-hidden="true">
            {hidden.slice(0, 3).map((item) => (
              <PluginStoreAvatar key={item.id} item={item} className="size-5 rounded-md" iconClassName="size-2.5" />
            ))}
          </span>
          <span className="min-w-0 truncate">
            {hidden.length > hiddenNames.length
              ? t("plugins.viewMore", {
                  names: hiddenNames.join("、"),
                  count: hidden.length - hiddenNames.length,
                })
              : t("plugins.viewMoreFew", { names: hiddenNames.join("、") })}
          </span>
        </button>
      ) : expanded && items.length > CATEGORY_VISIBLE_LIMIT ? (
        <button
          type="button"
          data-testid="plugin-store-group-toggle"
          data-group-key={groupKey}
          className="mt-2 rounded-xl px-2 py-2 text-ui-base text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
          onClick={() => onToggle(groupKey)}
        >
          {t("plugins.showLess")}
        </button>
      ) : null}
    </div>
  );
}

export interface PersonalMarketplaceGroup {
  marketplace: string;
  title: string;
  items: StorePluginItem[];
}

export function PluginStoreListView({
  items: allItems,
  marketplaces,
  actions,
  loading,
  query,
  onQueryChange,
  segment,
  onSegmentChange,
}: {
  items: StorePluginItem[];
  marketplaces: import("@vela/shared").PluginMarketplaceSummary[];
  actions: PluginStoreActions;
  loading: boolean;
  query: string;
  onQueryChange(query: string): void;
  segment: PluginStoreSegment;
  onSegmentChange(segment: PluginStoreSegment): void;
}) {
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const keyword = query.trim().toLowerCase();

  const segmentItems = allItems.filter((item) => resolvePluginStoreSegment(item) === segment);
  // 应用插件（带可打开界面）单独成区并从分类池剔除——与 ZCode 同分工：
  // uiItems 走专区，publicItems（非 ui）走 Featured/分类；个人分段
  // personalItems = publicItems（ui 插件在个人段同样进专区展示）。
  const uiItems = segmentItems.filter(isUiPluginItem);
  const publicItems = segmentItems.filter((item) => !isUiPluginItem(item));
  const personalItems = publicItems;

  const featuredItems = (() => {
    const byName = new Map<string, StorePluginItem>();
    for (const item of publicItems) {
      if (!byName.has(item.name)) byName.set(item.name, item);
    }
    const featured: StorePluginItem[] = [];
    const seen = new Set<string>();
    for (const marketplace of marketplaces) {
      if (!isPublicStoreMarketplaceId(marketplace.id)) continue;
      for (const name of marketplace.featured ?? []) {
        const item = byName.get(name);
        if (item && !seen.has(item.id)) {
          seen.add(item.id);
          featured.push(item);
        }
      }
    }
    return featured;
  })();

  const categoryGroups = (() => {
    const groups = new Map<string, StorePluginItem[]>();
    // 类目序/类内排序统一走 sortStoreItemsByCategory（ZCode 展示序），
    // 分组插入序即展示序，不再对分类名做字母序——那与参考图的
    // 生产力→开发者工具→…顺序不符。
    const sorted = sortStoreItemsByCategory(publicItems);
    for (const item of sorted) {
      const category = resolvePluginStoreCategory(item.category) ?? FALLBACK_CATEGORY;
      const group = groups.get(category) ?? [];
      group.push(item);
      groups.set(category, group);
    }
    return [...groups.entries()].map(([category, items]) => ({ category, items }));
  })();

  const personalGroups: PersonalMarketplaceGroup[] = (() => {
    const groups = new Map<string, StorePluginItem[]>();
    for (const item of personalItems) {
      const group = groups.get(item.marketplace) ?? [];
      group.push(item);
      groups.set(item.marketplace, group);
    }
    const byId = new Map(marketplaces.map((m) => [m.id, m]));
    const titled: PersonalMarketplaceGroup[] = [...groups.entries()].map(([marketplace, groupItems]) => ({
      marketplace,
      title: byId.get(marketplace)?.name ?? marketplace,
      items: [...groupItems].sort((a, b) => a.displayName.localeCompare(b.displayName)),
    }));
    const lastUpdatedById = new Map(
      marketplaces.flatMap((m) => (m.lastUpdated ? ([[m.id, m.lastUpdated]] as const) : [])),
    );
    return titled.sort((left, right) => {
      const leftAt = lastUpdatedById.get(left.marketplace) ?? "";
      const rightAt = lastUpdatedById.get(right.marketplace) ?? "";
      if (leftAt !== rightAt) return rightAt.localeCompare(leftAt);
      return left.title.localeCompare(right.title);
    });
  })();

  const searchResults = keyword
    ? segmentItems
        .filter((item) => itemMatchesQuery(item, keyword))
        .sort((a, b) => a.displayName.localeCompare(b.displayName))
    : [];

  const toggleGroup = (key: string) => {
    setExpandedGroups((current) => ({ ...current, [key]: !(current[key] ?? true) }));
  };

  return (
    <div className="@container/plugin-store space-y-6" data-testid="plugin-store-list">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <SegmentPill active={segment === "public"} testId="plugin-store-segment-public" label={t("plugins.segmentPublic")} onClick={() => onSegmentChange("public")} />
          <SegmentPill active={segment === "community"} testId="plugin-store-segment-community" label={t("plugins.segmentCommunity")} onClick={() => onSegmentChange("community")} />
          <SegmentPill active={segment === "personal"} testId="plugin-store-segment-personal" label={t("plugins.segmentPersonal")} onClick={() => onSegmentChange("personal")} />
        </div>
        <div className="relative ml-auto min-w-0 flex-[1_1_14rem] sm:max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-foreground-subtle" aria-hidden="true" />
          <input
            type="search"
            data-testid="plugin-store-search"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder={t("plugins.searchPlaceholder")}
            aria-label={t("plugins.searchPlaceholder")}
            className="h-9 w-full min-w-0 rounded-xl border border-input-border bg-input pl-9 pr-9 text-ui-base text-foreground placeholder:text-foreground-subtlest outline-none transition-[border-color,box-shadow] duration-150 hover:border-input-border-hover focus:border-input-border-focused focus:ring-2 focus:ring-ring/15 [&::-webkit-search-cancel-button]:appearance-none"
          />
          {query ? (
            <button
              type="button"
              onClick={() => onQueryChange("")}
              aria-label={t("plugins.searchClear")}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-foreground-subtlest transition-colors hover:text-foreground"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>

      {!keyword && uiItems.length > 0 ? (
        <section data-testid="plugin-store-ui-section">
          <div className="px-2 pb-2">
            <h2 className="text-ui-lg font-medium text-foreground">{t("plugins.uiTitle")}</h2>
          </div>
          <div aria-hidden="true" className="h-px bg-surface" />
          <div className="mt-2">
            <CollapsibleCardGroup
              groupKey={`ui:${segment}`}
              items={uiItems}
              expanded={expandedGroups[`ui:${segment}`] ?? true}
              onToggle={toggleGroup}
              actions={actions}
            />
          </div>
        </section>
      ) : null}

      {keyword ? (
        <StoreSection title={t("plugins.searchResults", { count: searchResults.length })}>
          {searchResults.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border px-4 py-3 text-ui-base text-foreground-subtle">
              {t("plugins.searchEmpty")}
            </p>
          ) : (
            <CardGrid items={searchResults} actions={actions} />
          )}
        </StoreSection>
      ) : segment !== "personal" ? (
        <>
          {segment === "community" && segmentItems.length === 0 && !loading ? (
            <p data-testid="plugin-store-community-empty" className="py-8 text-center text-ui-base text-foreground-subtle">
              {t("plugins.communityEmpty")}
            </p>
          ) : null}
          {loading ||
          categoryGroups.length > 0 ||
          featuredItems.length > 0 ||
          (segment === "public" && uiItems.length === 0) ? (
            featuredItems.length === 0 && categoryGroups.length === 0 ? (
              <p className="rounded-xl border border-dashed border-border px-4 py-3 text-ui-base text-foreground-subtle">
                {loading ? t("plugins.catalogLoading") : t("plugins.empty")}
              </p>
            ) : (
              <div>
                {featuredItems.length > 0 ? (
                  <StoreSection title={t("plugins.featured")} className="py-4 first:pt-0 last:pb-0">
                    <CardGrid items={featuredItems} actions={actions} />
                  </StoreSection>
                ) : null}
                {categoryGroups.map((group) => (
                  <StoreSection
                    key={group.category}
                    className="py-4 first:pt-0 last:pb-0"
                    title={
                      group.category === FALLBACK_CATEGORY
                        ? t("plugins.category.other")
                        : (() => {
                            const labelKey = KNOWN_CATEGORY_LABEL_KEYS[group.category];
                            return labelKey ? t(labelKey) : group.category;
                          })()
                    }
                  >
                    <CollapsibleCardGroup
                      groupKey={`category:${group.category}`}
                      items={group.items}
                      expanded={expandedGroups[`category:${group.category}`] ?? true}
                      onToggle={toggleGroup}
                      actions={actions}
                    />
                  </StoreSection>
                ))}
              </div>
            )
          ) : null}
        </>
      ) : personalGroups.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border px-4 py-3 text-ui-base text-foreground-subtle">
          {t("plugins.personalEmpty")}
        </p>
      ) : (
        <div>
          {personalGroups.map((group) => (
            <StoreSection key={group.marketplace} title={group.title} className="py-4 first:pt-0 last:pb-0">
              <CollapsibleCardGroup
                groupKey={`marketplace:${group.marketplace}`}
                items={group.items}
                expanded={expandedGroups[`marketplace:${group.marketplace}`] ?? true}
                onToggle={toggleGroup}
                actions={actions}
              />
            </StoreSection>
          ))}
        </div>
      )}
    </div>
  );
}

