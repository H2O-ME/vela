/**
 * 插件商店详情视图（移植 ZCode PluginStoreDetailView：大图标 + 标题/动作行、
 * 更新横幅、组件分区、信息区、高级折叠）。
 *
 * Vela 一期差异：无 hero/示例提示词、无外部链接跳转（无 openExternal 原语，
 * 外链只展示文本）、未安装条目无 describe 补拉——组件清单只来自已安装枚举，
 * 未安装显示说明文案（偏离见 docs/zcode-deviations.md #25）。
 */
import {
  Anchor,
  ArrowLeft,
  Bot,
  ChevronRight,
  Server,
  Terminal,
  WandSparkles,
} from "lucide-react";
import { t, type MessageId } from "../../i18n/messages.js";
import { Button } from "../ui/button.js";
import { Toggle } from "../settings/SettingsControls.js";
import {
  canUpdateItem,
  resolvePluginStoreCategory,
  type PluginStoreActions,
  type StorePluginItem,
} from "./PluginStorePage.js";
import {
  PluginStoreAvatar,
  PluginStoreInstallButton,
  PluginStoreItemMenu,
  PluginStoreOrphanedHint,
  PluginStorePaidPlanBadge,
  PluginStoreUpdateBadge,
  PluginStoreUpdateButton,
} from "./PluginStoreCard.js";
import { KNOWN_CATEGORY_LABEL_KEYS } from "./PluginStoreViews.js";

const SECTION_ORDER = ["mcp", "skill", "command", "agent", "hook"] as const;
type SectionKind = (typeof SECTION_ORDER)[number];

const SECTION_TITLE_KEYS: Record<SectionKind, MessageId> = {
  mcp: "plugins.section.mcp",
  skill: "plugins.section.skills",
  command: "plugins.section.commands",
  agent: "plugins.section.agents",
  hook: "plugins.section.hooks",
};

const SECTION_ICONS: Record<SectionKind, typeof Server> = {
  mcp: Server,
  skill: WandSparkles,
  command: Terminal,
  agent: Bot,
  hook: Anchor,
};

function ComponentSection({
  kind,
  items,
}: {
  kind: SectionKind;
  items: readonly { name: string; description?: string }[];
}) {
  const Icon = SECTION_ICONS[kind];
  return (
    <section data-testid="plugin-store-component-section" data-component-kind={kind}>
      <div className="flex items-baseline gap-2 border-b border-border pb-2">
        <h2 className="text-ui-lg font-semibold text-foreground">{t(SECTION_TITLE_KEYS[kind])}</h2>
        <span className="text-ui-base text-foreground-subtle">{items.length}</span>
      </div>
      <ul className="mt-1 divide-y divide-border/60">
        {items.map((componentItem) => (
          <li key={componentItem.name} className="flex min-w-0 items-center gap-3 py-2.5">
            <span aria-hidden="true" className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-surface text-foreground-subtle">
              <Icon className="size-4" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-ui-base font-medium text-foreground">{componentItem.name}</div>
              {componentItem.description ? (
                <div className="mt-0.5 line-clamp-1 text-ui-base text-foreground-subtle">{componentItem.description}</div>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function pickHttpsUrl(...candidates: Array<string | undefined>): string | undefined {
  return candidates.find(
    (candidate): candidate is string =>
      typeof candidate === "string" && candidate.startsWith("https://"),
  );
}

export function PluginStoreDetailView({
  item,
  actions,
  onBack,
}: {
  item: StorePluginItem;
  actions: PluginStoreActions;
  onBack(): void;
}) {
  const displayName = item.displayName;
  const description = item.description;
  const componentGroups = item.info?.components ?? [];
  const orderedGroups = SECTION_ORDER.map((kind) =>
    componentGroups.find((group) => group.kind === kind),
  ).filter((group): group is NonNullable<typeof group> => group !== undefined);

  const developer = item.listing?.author;
  // 分类标签与列表分组共用同一份归一（guides → utilities），避免详情显示
  // 原始值、列表进另一组的不一致。
  const category = resolvePluginStoreCategory(item.category);
  const categoryLabel = category
    ? (KNOWN_CATEGORY_LABEL_KEYS[category] ? t(KNOWN_CATEGORY_LABEL_KEYS[category]) : category)
    : undefined;
  const version = item.info?.version ?? item.summary?.version;
  const website = pickHttpsUrl(item.listing?.homepage);
  const privacyPolicy = pickHttpsUrl(item.listing?.privacyPolicy);
  const termsOfService = pickHttpsUrl(item.listing?.termsOfService);

  const infoRows: Array<{ key: string; label: string; value: string }> = [];
  if (developer) infoRows.push({ key: "developer", label: t("plugins.infoDeveloper"), value: developer });
  if (categoryLabel) infoRows.push({ key: "category", label: t("plugins.infoCategory"), value: categoryLabel });
  if (version) infoRows.push({ key: "version", label: t("plugins.infoVersion"), value: version });

  const linkRows: Array<{ key: string; label: string; url: string }> = [];
  if (website) linkRows.push({ key: "website", label: t("plugins.infoWebsite"), url: website });
  if (privacyPolicy) linkRows.push({ key: "privacyPolicy", label: t("plugins.infoPrivacyPolicy"), url: privacyPolicy });
  if (termsOfService) linkRows.push({ key: "termsOfService", label: t("plugins.infoTermsOfService"), url: termsOfService });

  const updatePending = canUpdateItem(item);

  return (
    <div className="space-y-8" data-testid="plugin-store-detail" data-plugin-id={item.id}>
      <Button variant="ghost" data-testid="plugin-store-detail-back" onClick={onBack}>
        <ArrowLeft className="size-4" aria-hidden="true" />
        {t("plugins.back")}
      </Button>

      <div className="space-y-3">
        <PluginStoreAvatar item={item} className="size-16 rounded-2xl" iconClassName="size-6" />
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h1 className="min-w-0 break-words text-ui-xl font-medium text-foreground">{displayName}</h1>
            <PluginStorePaidPlanBadge item={item} />
            <PluginStoreUpdateBadge item={item} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <PluginStoreUpdateButton item={item} actions={actions} size="md" />
            {item.installed ? (
              <>
                <PluginStoreItemMenu item={item} actions={actions} />
                {item.info ? (
                  <span
                    className="inline-flex items-center gap-2"
                    onClick={(event) => event.stopPropagation()}
                    aria-busy={actions.isToggling(item.id)}
                  >
                    <span className="text-ui-base text-foreground-subtle">
                      {item.info.enabled ? t("plugins.enabled") : t("plugins.disabled")}
                    </span>
                    <Toggle
                      checked={item.info.enabled}
                      disabled={actions.isBusy(item.id)}
                      label={t(item.info.enabled ? "plugins.toggleDisable" : "plugins.toggleEnable", {
                        name: displayName,
                      })}
                      onChange={(enabled) => actions.onSetEnabled(item, enabled)}
                    />
                  </span>
                ) : null}
              </>
            ) : (
              <PluginStoreInstallButton item={item} actions={actions} size="md" />
            )}
          </div>
        </div>
        {description ? (
          <p data-testid="plugin-store-description" className="text-ui-base text-foreground-subtle">
            {description}
          </p>
        ) : null}
        <PluginStoreOrphanedHint item={item} large />
      </div>

      {updatePending ? (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2">
          <div className="min-w-0">
            <p className="text-ui-base font-medium text-foreground">
              {t("plugins.detailUpdateAvailable", { version: item.summary?.version ?? "" })}
            </p>
            <p className="text-ui-xs text-foreground-subtle">{t("plugins.detailUpdateNewSessionsNote")}</p>
          </div>
          <Button
            type="button"
            data-testid="plugin-store-detail-update"
            variant="secondary"
            size="sm"
            disabled={actions.isBusy(item.id)}
            onClick={() => actions.onUpdate(item)}
          >
            {actions.isBusy(item.id) ? t("plugins.updating") : t("plugins.update")}
          </Button>
        </div>
      ) : null}

      {orderedGroups.length > 0 ? (
        orderedGroups.map((group) => (
          <ComponentSection key={group.kind} kind={group.kind as SectionKind} items={group.items} />
        ))
      ) : item.installed ? (
        <p className="text-ui-base text-foreground-subtle">{t("plugins.noComponents")}</p>
      ) : (
        <p className="text-ui-base text-foreground-subtle">{t("plugins.candidateComponentsHint")}</p>
      )}

      {infoRows.length > 0 || linkRows.length > 0 ? (
        <section>
          <div className="border-b border-border pb-2">
            <h2 className="text-ui-lg font-semibold text-foreground">{t("plugins.infoTitle")}</h2>
          </div>
          <dl className="mt-3 space-y-2.5">
            {infoRows.map((row) => (
              <div key={row.key} className="grid grid-cols-[8rem_minmax(0,1fr)] items-baseline gap-3">
                <dt className="text-ui-base text-foreground-subtle">{row.label}</dt>
                <dd className="min-w-0 truncate text-ui-base text-foreground">{row.value}</dd>
              </div>
            ))}
            {linkRows.map((row) => (
              <div key={row.key} className="grid grid-cols-[8rem_minmax(0,1fr)] items-baseline gap-3">
                <dt className="text-ui-base text-foreground-subtle">{row.label}</dt>
                <dd className="min-w-0">
                  <span className="truncate text-ui-base text-foreground-subtle" title={row.url}>
                    {row.url}
                  </span>
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}

      {item.info?.installPath ? (
        <details className="group/advanced border-t border-border pt-4" data-testid="plugin-store-advanced">
          <summary className="flex cursor-pointer list-none items-center gap-2 text-ui-base font-medium text-foreground-subtle transition-colors hover:text-foreground">
            <ChevronRight className="size-3.5 transition-transform group-open/advanced:rotate-90" aria-hidden="true" />
            {t("plugins.detailMoreDetails")}
          </summary>
          <div className="mt-3 space-y-2.5">
            <div className="grid grid-cols-[8rem_minmax(0,1fr)] items-baseline gap-3">
              <span className="text-ui-base text-foreground-subtle">{t("plugins.detailRootPath")}</span>
              <span className="min-w-0 truncate text-ui-base text-foreground" title={item.info.installPath}>
                {item.info.installPath}
              </span>
            </div>
          </div>
        </details>
      ) : null}
    </div>
  );
}
