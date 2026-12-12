import { useEffect, useState } from "react";
import { LoaderCircle, Plus, RefreshCw, Sparkles } from "lucide-react";
import type { ModelsCatalogState, ProviderView } from "@vela/shared";
import { useVelaServices, useVelaStore } from "../../store/StoreProvider.js";
import { cn } from "../../lib/cn.js";
import { t } from "../../i18n/messages.js";
import { Button } from "../ui/button.js";
import { ProviderDetailForm } from "./ProviderDetailForm.js";
import { CloudModelSetupEntry } from "./CloudModelSetup.js";
import { ProviderGlyph } from "./SettingsControls.js";

/**
 * 「模型设置」分区。
 *
 * 结构照 ZCode `ModelProviderSection` + `SectionLayout`：
 * 顶部说明与「刷新 / 添加供应商」，下方一张 `224px + 详情` 的双栏卡片，
 * 左栏按「内置供应商 / 自定义供应商」分组，右侧是当前供应商的编辑表单。
 *
 * 与 ZCode 的差异：ZCode 的供应商导航支持拖拽排序、预置卡片与 Coding Plan；
 * Vela 只有内置与自定义两类，排序沿用 position（新建追加），不提供拖拽。
 */
export function ModelSettingsSection({
  onDirtyChange,
  highlightedSettingId,
}: {
  /** 表单脏态上报（设置页用它在分区切换/返回前弹「丢弃」确认）。 */
  onDirtyChange?: (dirty: boolean) => void;
  /** 搜索定位目标字段 id（宿主 searchTarget 派生）。 */
  highlightedSettingId?: string | null;
} = {}) {
  const providers = useVelaStore((state) => state.providers);
  const loadProviders = useVelaStore((state) => state.loadProviders);
  const services = useVelaServices();

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [drafting, setDrafting] = useState(false);
  const [draftKey, setDraftKey] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  // 模型能力目录只在进入设置页时拉一次（Host 侧 24h 缓存）。目录是能力补全，
  // 拉取失败不阻塞供应商编辑：降级为空表让表单退回手填（ZCode 智能配置不可用时同行为）。
  const [catalog, setCatalog] = useState<ModelsCatalogState | null>(null);
  const [catalogRefreshing, setCatalogRefreshing] = useState(false);

  useEffect(() => {
    let alive = true;
    void services.modelsCatalogService.list().then(
      (state) => { if (alive) setCatalog(state); },
      () => {
        if (alive) setCatalog({ status: "unavailable", fetchedAt: null, entries: [] });
      },
    );
    return () => { alive = false; };
  }, [services]);

  const builtinProviders = providers.filter((provider) => provider.isBuiltin);
  const customProviders = providers.filter((provider) => !provider.isBuiltin);
  // 没有显式选择（首次进入、删除当前项后）时回退到列表第一项。
  // 用派生值而不是 effect 追写 selectedId：删除时"清空选择"与 effect 的自动选中
  // 会竞争同一个状态，谁最后执行取决于批处理顺序，表现为删除后停在空状态。
  const selected =
    providers.find((provider) => provider.id === selectedId) ??
    (drafting ? null : (providers[0] ?? null));

  async function refresh(): Promise<void> {
    setRefreshing(true);
    try {
      await loadProviders();
    } finally {
      setRefreshing(false);
    }
  }

  async function refreshCatalog(): Promise<void> {
    setCatalogRefreshing(true);
    try {
      setCatalog(await services.modelsCatalogService.refresh());
    } catch {
      setCatalog({ status: "unavailable", fetchedAt: null, entries: [] });
    } finally {
      setCatalogRefreshing(false);
    }
  }

  function startDraft(): void {
    setDrafting(true);
    setSelectedId(null);
    setDraftKey((key) => key + 1);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-xl text-ui-base leading-6 text-[var(--color-foreground-subtle)]">
          {t("settings.modelProviderDescription")}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <CloudModelSetupEntry />
          <Button
            variant="secondary"
            size="sm"
            disabled={refreshing}
            onClick={() => void refresh()}
          >
            {refreshing ? (
              <LoaderCircle className="size-3.5 animate-spin" strokeWidth={1.8} />
            ) : (
              <RefreshCw className="size-3.5" strokeWidth={1.8} />
            )}
            {t("settings.modelProvider.refresh")}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={catalogRefreshing}
            title={t("vela.settings.modelCatalog.refresh")}
            onClick={() => void refreshCatalog()}
          >
            {catalogRefreshing ? (
              <LoaderCircle className="size-3.5 animate-spin" strokeWidth={1.8} />
            ) : (
              <Sparkles className="size-3.5" strokeWidth={1.8} />
            )}
            {t("vela.settings.modelCatalog.refresh")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            data-settings-row="provider-add"
            onClick={startDraft}
          >
            <Plus className="size-3.5" strokeWidth={1.8} />
            {t("settings.modelProvider.add")}
          </Button>
        </div>
      </div>

      <div className="overflow-clip rounded-xl border border-[var(--color-border)] bg-[var(--color-card)]">
        <div className="grid min-h-[36rem] grid-cols-1 md:grid-cols-[224px_minmax(0,1fr)]">
          <div className="min-w-0 border-b border-[var(--color-border)] p-2 md:border-b-0 md:border-r">
            <div className="flex flex-col gap-3">
              <ProviderNavGroup
                title={t("settings.modelProvider.builtinGroup")}
                providers={builtinProviders}
                selectedId={drafting ? null : selected?.id ?? null}
                onSelect={(id) => {
                  setDrafting(false);
                  setSelectedId(id);
                }}
              />
              {customProviders.length > 0 ? (
                <ProviderNavGroup
                  title={t("settings.modelProvider.customGroup")}
                  providers={customProviders}
                  selectedId={drafting ? null : selected?.id ?? null}
                  onSelect={(id) => {
                    setDrafting(false);
                    setSelectedId(id);
                  }}
                />
              ) : null}
              {drafting ? (
                <div className="flex h-8 items-center gap-2 rounded-lg border border-[var(--color-border-hover)] bg-[var(--color-selected)] px-2 text-ui-base font-medium text-[var(--color-foreground)]">
                  <span className="flex size-4 shrink-0 items-center justify-center rounded border border-dashed border-[var(--color-border-hover)]" />
                  <span className="min-w-0 truncate">{t("vela.settings.providerNewTitle")}</span>
                </div>
              ) : null}
            </div>
          </div>

          <div className="min-w-0 p-4 sm:p-6">
            {drafting ? (
              <ProviderDetailForm
                key={`draft-${String(draftKey)}`}
                provider={null}
                catalog={catalog}
                highlightedSettingId={highlightedSettingId}
                onDirtyChange={onDirtyChange}
                onSaved={(saved) => {
                  setDrafting(false);
                  setSelectedId(saved.id);
                }}
                onDeleted={() => setDrafting(false)}
                onCancelDraft={() => {
                  setDrafting(false);
                  setSelectedId(null);
                }}
              />
            ) : selected ? (
              <ProviderDetailForm
                key={selected.id}
                provider={selected}
                catalog={catalog}
                highlightedSettingId={highlightedSettingId}
                onDirtyChange={onDirtyChange}
                onSaved={(saved) => setSelectedId(saved.id)}
                onDeleted={() => setSelectedId(null)}
                onCancelDraft={() => setSelectedId(null)}
              />
            ) : (
              <div className="flex h-full min-h-64 items-center justify-center">
                <p className="max-w-xs text-center text-ui-base leading-6 text-[var(--color-foreground-subtlest)]">
                  {t("vela.settings.providerSelectHint")}
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function ProviderNavGroup({
  title,
  providers,
  selectedId,
  onSelect,
}: {
  title: string;
  providers: ProviderView[];
  selectedId: string | null;
  onSelect(providerId: string): void;
}) {
  if (providers.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <h3 className="flex h-7 items-center px-2 text-ui-sm font-semibold text-[var(--color-foreground-subtlest)]">
        {title}
      </h3>
      {providers.map((provider) => {
        const active = provider.id === selectedId;
        return (
          <button
            key={provider.id}
            type="button"
            aria-selected={active}
            onClick={() => onSelect(provider.id)}
            className={cn(
              "flex h-8 w-full items-center gap-2 rounded-lg border px-2 text-left text-ui-base font-medium transition-colors",
              active
                ? "border-[var(--color-border-hover)] bg-[var(--color-selected)] text-[var(--color-foreground)]"
                : "border-transparent text-[var(--color-foreground)] hover:border-[var(--color-border-hover)]/60",
            )}
          >
            <ProviderGlyph name={provider.name} />
            <span className="min-w-0 flex-1 truncate">{provider.name}</span>
            <span
              title={
                !provider.enabled
                  ? t("settings.modelProvider.enabled")
                  : provider.apiKeyUnavailable
                    ? t("vela.error.credentialUnavailable")
                    : provider.hasApiKey
                    ? t("vela.settings.configured")
                    : t("vela.settings.needsKey")
              }
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                !provider.enabled
                  ? "bg-[var(--color-foreground-subtlest)]/40"
                  : provider.hasApiKey
                    ? "bg-[var(--color-success)]"
                    : "bg-[var(--color-warning)]",
              )}
            />
          </button>
        );
      })}
    </div>
  );
}
