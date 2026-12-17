import { useEffect, useState } from "react";
import { LoaderCircle, Plus, RefreshCw, Server } from "lucide-react";
import type { ModelsCatalogState, ProviderView } from "@vela/shared";
import { useVelaServices, useVelaStore } from "../../store/StoreProvider.js";
import { cn } from "../../lib/cn.js";
import { t } from "../../i18n/messages.js";
import { Button } from "../ui/button.js";
import { ConfirmDialog } from "../ui/prompt-dialog.js";
import { ProviderDetailForm } from "./ProviderDetailForm.js";
import { CloudModelSetupEntry } from "./CloudModelSetup.js";
import { ProviderGlyph } from "./SettingsControls.js";

/** 对应 ZCode ModelProviderSection / Navigation。浏览和编辑不写入当前会话的模型选择。 */
export function ModelSettingsSection({ onDirtyChange, highlightedSettingId, searchNonce }: {
  onDirtyChange?: (dirty: boolean) => void;
  highlightedSettingId?: string | null;
  searchNonce?: number;
} = {}) {
  const providers = useVelaStore((state) => state.providers);
  const loaded = useVelaStore((state) => state.providersLoaded);
  const preferred = useVelaStore((state) => state.sessions.find((s) => s.id === state.activeSessionId)?.model?.providerId
    ?? state.draftModel?.providerId ?? state.preferredModel?.providerId);
  // undefined 跟随初始落点，null 明确表示新增。显式选中后，后台事件只更新对应行。
  const [selection, setSelection] = useState<string | null | undefined>();
  const [pending, setPending] = useState<{ id: string | null } | null>(null);
  const [dirty, setDirty] = useState(false);
  const services = useVelaServices();
  const [catalog, setCatalog] = useState<ModelsCatalogState | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => {
    let alive = true;
    setRefreshing(true);
    const request = refresh ? services.modelsCatalogService.refresh() : services.modelsCatalogService.list();
    void request.then((next) => { if (alive) setCatalog(next); }, () => {
      if (alive) setCatalog((previous) => ({ status: "unavailable", fetchedAt: previous?.fetchedAt ?? null, entries: previous?.entries ?? [] }));
    }).finally(() => { if (alive) setRefreshing(false); });
    return () => { alive = false; };
  }, [services, refresh]);
  useEffect(() => { onDirtyChange?.(dirty); }, [onDirtyChange, dirty]);

  const drafting = selection === null;
  const selected = drafting ? null : providers.find((p) => p.id === (selection ?? preferred))
    ?? providers.find((p) => p.enabled && p.hasApiKey) ?? providers[0] ?? null;
  function show(id?: string | null) {
    setPending(null);
    setDirty(false);
    setSelection(id);
  }
  function requestSelection(id: string | null) {
    if (id === (drafting ? null : selected?.id)) return;
    if (dirty) setPending({ id });
    else show(id);
  }

  const groups = [true, false].map((builtin) => ({
    label: t(builtin ? "settings.modelProvider.builtinGroup" : "settings.modelProvider.customGroup"),
    items: providers.filter((p) => p.isBuiltin === builtin),
  }));
  const catalogStatus = refreshing ? "正在更新能力目录" : catalog?.status === "unavailable"
    ? catalog.entries.length ? "正在使用上次的能力目录" : "能力目录暂不可用" : "模型能力自动匹配";
  return (
    <div className="@container/models min-w-0 space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <p className="min-w-0 flex-[1_1_16rem] text-ui-base leading-6 text-foreground-subtle">{t("settings.modelProviderDescription")}</p>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <CloudModelSetupEntry disabled={dirty} />
          <Button
            variant="outline"
            size="icon-md"
            disabled={refreshing}
            aria-label="刷新能力目录"
            title={`${catalogStatus} · 刷新能力目录`}
            onClick={() => setRefresh((n) => n + 1)}
          >
            {refreshing ? <LoaderCircle className="size-4 motion-safe:animate-spin" /> : <RefreshCw className="size-4" />}
          </Button>
          <Button variant="primary" size="md" className="rounded-lg" data-settings-row="provider-add" onClick={() => requestSelection(null)}>
            <Plus className="size-4" />{t("settings.modelProvider.add")}
          </Button>
        </div>
      </header>
      <div className="overflow-clip rounded-xl border border-border bg-card">
        <div className="grid min-h-[36rem] grid-cols-[56px_minmax(0,1fr)] @min-[46rem]/models:grid-cols-[224px_minmax(0,1fr)]">
          <aside className="min-w-0 border-r border-border px-1.5 py-3 @min-[46rem]/models:px-2 @min-[46rem]/models:py-2">
            <nav aria-label="模型供应商" className="flex min-h-0 flex-col gap-3">
              {groups.map(({ label, items }) => items.length ? (
                <div key={label} className="flex flex-col gap-2">
                  <div className="flex h-7 items-center px-2 @max-[46rem]/models:hidden">
                    <h3 className="text-ui-sm font-semibold text-foreground-subtlest">{label}</h3>
                  </div>
                  {items.map((item) => <ProviderItem key={item.id} provider={item} active={selected?.id === item.id} onSelect={() => requestSelection(item.id)} />)}
                </div>
              ) : null)}
              {drafting && (
                <div className="flex h-8 items-center justify-center gap-2 rounded-lg border border-border-hover bg-card-selected px-2 text-ui-base font-medium text-foreground">
                  <Plus className="size-4 shrink-0" />
                  <span className="hidden min-w-0 flex-1 truncate @min-[46rem]/models:block">新供应商</span>
                </div>
              )}
            </nav>
          </aside>
          {selected || drafting ? (
            <ProviderDetailForm key={selected?.id ?? "new-provider"} provider={selected} catalog={catalog}
              highlightedSettingId={highlightedSettingId} searchNonce={searchNonce}
              onDirtyChange={setDirty} onSaved={(saved) => show(saved.id)} onDeleted={() => show()} onCancelDraft={() => show()} />
          ) : (
            <div role="status" className="flex min-h-0 flex-col items-center justify-center gap-3 text-ui-base text-foreground-subtle">
              <Server className="size-7" strokeWidth={1.5} />
              {loaded ? "添加供应商，配置可用的对话模型" : "正在加载供应商…"}
            </div>
          )}
        </div>
      </div>
      <ConfirmDialog open={pending !== null} titleId="provider-switch" title={t("settings.discard.title")}
        description={t("settings.discard.description")} confirmLabel="放弃并切换" destructive
        onCancel={() => setPending(null)} onConfirm={() => { if (pending) show(pending.id); }} />
    </div>
  );
}

function ProviderItem({ provider, active, onSelect }: { provider: ProviderView; active: boolean; onSelect(): void }) {
  const status = !provider.enabled ? "已停用" : provider.hasApiKey ? "已配置" : "未配置";
  return (
    <button type="button" title={`${provider.name} · ${status}`} aria-label={`${provider.name}，${status}`} aria-current={active}
      className={cn(
        "relative box-border flex h-8 w-full min-w-0 items-center justify-center gap-2 rounded-lg border px-2 py-1 text-left text-ui-base font-medium transition-colors @max-[46rem]/models:gap-0 @max-[46rem]/models:px-0",
        active ? "border-border-hover bg-card-selected text-foreground" : "border-transparent text-foreground hover:border-border-hover/60",
      )}
      onClick={onSelect}>
      <ProviderGlyph name={provider.name} className="size-5 shrink-0 text-ui-caption" />
      <span className="hidden min-w-0 flex-1 truncate @min-[46rem]/models:block">{provider.name}</span>
      <span className={cn("hidden size-2 shrink-0 rounded-full @min-[46rem]/models:block", provider.enabled && provider.hasApiKey ? "bg-success" : "border border-foreground-subtlest")} />
    </button>
  );
}
