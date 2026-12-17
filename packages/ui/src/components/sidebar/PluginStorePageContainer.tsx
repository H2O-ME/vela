/**
 * 插件市场整页容器（移植 ZCode PluginStorePage 的编排职责）。
 *
 * 状态所有权：Host 的 IPluginsService 是唯一写者；本页持有 view/segment/query/
 * busy 等纯 UI 状态，overview 由 getOverview 首载、mutations 返回新值。
 * Auto-refresh 在 Host 侧（service.ts getOverview 后 claim 官方市场，
 * 10 分钟节流）——UI 首帧只读本地快照，节流状态不跨进程复制。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Blocks, LoaderCircle, RefreshCw, Store } from "lucide-react";
import type {
  PluginMarketplaceSummary,
  PluginsOverviewResult,
} from "@vela/shared";
import { cn } from "../../lib/cn.js";
import { useVelaServices } from "../../store/StoreProvider.js";
import { t } from "../../i18n/messages.js";
import { toast } from "../ui/toast.js";
import { Button } from "../ui/button.js";
import { ScrollFadeViewport } from "../ui/scroll-fade-viewport.js";
import {
  buildStoreItems,
  canUpdateItem,
  hasInstallableUpdate,
  parsePluginRef,
  useEscapeToBack,
  type PluginStoreActions,
  type PluginStoreSegment,
  type PluginStoreView,
  type StorePluginItem,
} from "./PluginStorePage.js";
import { PluginStoreListView } from "./PluginStoreViews.js";
import { PluginStoreDetailView } from "./PluginStoreDetailView.js";
import {
  AddMarketplaceSourceDialog,
  PluginStoreSourcesDialog,
  PluginUninstallConfirmDialog,
} from "./PluginStoreDialogs.js";
import { ConfirmDialog } from "../ui/prompt-dialog.js";

type LoadState =
  | { status: "loading" }
  | { status: "ready"; overview: PluginsOverviewResult }
  | { status: "error"; message: string };

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function PluginStorePage({
  workspacePath,
}: {
  workspacePath: string | null;
}) {
  const { pluginsService } = useVelaServices();
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [view, setView] = useState<PluginStoreView>("store");
  const [detailPluginId, setDetailPluginId] = useState<string | null>(null);
  const [segment, setSegment] = useState<PluginStoreSegment>("public");
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [addSourceOpen, setAddSourceOpen] = useState(false);
  const [addMarketplaceError, setAddMarketplaceError] = useState<string | null>(null);
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [pendingUninstall, setPendingUninstall] = useState<StorePluginItem | null>(null);
  const [marketplaceToRemove, setMarketplaceToRemove] =
    useState<PluginMarketplaceSummary | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const storeScrollTopRef = useRef(0);

  const load = useCallback(async (): Promise<void> => {
    if (!workspacePath) return;
    setState({ status: "loading" });
    try {
      const overview = await pluginsService.getOverview({ workspacePath });
      setState({ status: "ready", overview });
    } catch (error) {
      setState({ status: "error", message: errorMessageOf(error) });
    }
  }, [pluginsService, workspacePath]);

  useEffect(() => {
    if (!workspacePath) return;
    let cancelled = false;
    setState({ status: "loading" });
    void pluginsService
      .getOverview({ workspacePath })
      .then((overview) => {
        if (!cancelled) setState({ status: "ready", overview });
      })
      .catch((error: unknown) => {
        if (!cancelled) setState({ status: "error", message: errorMessageOf(error) });
      });
    return () => {
      cancelled = true;
    };
  }, [pluginsService, workspacePath]);

  const overview = state.status === "ready" ? state.overview : null;
  const items = useMemo(
    () => (overview ? buildStoreItems(overview) : []),
    [overview],
  );
  const itemById = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const detailItem = detailPluginId ? (itemById.get(detailPluginId) ?? null) : null;

  const isBusy = useCallback(
    (pluginId: string) => busyIds.has(pluginId),
    [busyIds],
  );
  const isToggling = useCallback((pluginId: string) => togglingId === pluginId, [togglingId]);

  // 详情条目消失（卸载/来源移除后）时回到列表，避免空详情。
  useEffect(() => {
    if (view === "detail" && detailPluginId && !itemById.has(detailPluginId)) {
      setView("store");
      setDetailPluginId(null);
    }
  }, [detailPluginId, itemById, view]);

  const openDetail = useCallback((pluginId: string) => {
    storeScrollTopRef.current = scrollRef.current?.scrollTop ?? 0;
    setDetailPluginId(pluginId);
    setView("detail");
    requestAnimationFrame(() => {
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
    });
  }, []);

  const backToStore = useCallback(() => {
    setView("store");
    setDetailPluginId(null);
    requestAnimationFrame(() => {
      if (scrollRef.current) scrollRef.current.scrollTop = storeScrollTopRef.current;
    });
  }, []);

  useEscapeToBack(view === "detail" || view === "manage", backToStore);

  /**
   * 统一 mutation 收尾：成功把新 overview 写回页面；失败默认 toast。
   * 需要把错误留在原地展示的组件（如添加市场源弹窗）传 silentError，
   * 由 runMutation 把真实错误消息返回给调用方，而不是笼统的「操作失败」。
   */
  const runMutation = useCallback(
    async (
      key: string,
      action: () => Promise<{ overview: PluginsOverviewResult }>,
      opts?: { toggling?: string; silentError?: boolean },
    ): Promise<{ ok: boolean; overview?: PluginsOverviewResult; error?: string }> => {
      setBusyIds((prev) => new Set(prev).add(key));
      if (opts?.toggling) setTogglingId(opts.toggling);
      try {
        const result = await action();
        setState({ status: "ready", overview: result.overview });
        return { ok: true, overview: result.overview };
      } catch (error) {
        const message = errorMessageOf(error);
        if (!opts?.silentError) {
          toast(`${t("plugins.actionFailed")}: ${message}`);
        }
        return { ok: false, error: message };
      } finally {
        setBusyIds((prev) => {
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
        if (opts?.toggling) setTogglingId(null);
      }
    },
    [],
  );

  const actions: PluginStoreActions = useMemo(
    () => ({
      onOpenDetail: openDetail,
      isBusy,
      isToggling,
      onInstall: (item) => {
        if (!workspacePath) return;
        const { name, marketplace } = parsePluginRef(item.id);
        void runMutation(item.id, () =>
          pluginsService.installPlugin({ workspacePath, pluginName: name, marketplace }),
        );
      },
      onUpdate: (item) => {
        if (!workspacePath) return;
        void runMutation(item.id, () =>
          pluginsService.installPlugin({
            workspacePath,
            pluginName: item.name,
            marketplace: item.marketplace,
          }),
        );
      },
      onUninstall: (item) => setPendingUninstall(item),
      onSetEnabled: (item, enabled) => {
        if (!workspacePath) return;
        void runMutation(item.id, () =>
          pluginsService.setPluginEnabled({
            workspacePath,
            pluginName: item.name,
            marketplace: item.marketplace,
            enabled,
          }), { toggling: item.id });
      },
    }),
    [isBusy, isToggling, openDetail, pluginsService, runMutation, workspacePath],
  );

  const handleRefresh = useCallback(async () => {
    if (!workspacePath) return;
    setRefreshing(true);
    const result = await runMutation("__refresh__", () =>
      pluginsService.updateMarketplace({ workspacePath }),
    );
    setRefreshing(false);
    if (!result.ok || !result.overview) return;
    // 完成提示照 ZCode checkForUpdates：按刷新后可更新插件数播报，
    // 不再是无条件的「插件市场已刷新」——用户点刷新是为了知道有没有新版。
    const pendingCount = result.overview.installedPlugins.filter((plugin) =>
      result.overview!.availablePlugins.some(
        (entry) => entry.id === plugin.id && entry.updateAvailable,
      ),
    ).length;
    if (pendingCount > 0) {
      toast(t("plugins.checkForUpdatesFound", { count: pendingCount }));
    } else {
      toast(t("plugins.checkForUpdatesNone"));
    }
  }, [pluginsService, runMutation, workspacePath]);

  const handleAddMarketplace = useCallback(
    async (source: string): Promise<boolean> => {
      if (!workspacePath) return false;
      // silentError：错误要留在弹窗里同层展示（ZCode 同纪律），弹窗遮罩下
      // 的全局 toast 用户根本看不到。
      const result = await runMutation(
        "__add-marketplace__",
        () => pluginsService.addMarketplace({ workspacePath, source }),
        { silentError: true },
      );
      setAddMarketplaceError(
        result.ok ? null : (result.error ?? t("plugins.actionFailed")),
      );
      if (result.ok) setSegment("personal");
      return result.ok;
    },
    [pluginsService, runMutation, workspacePath],
  );

  const confirmUninstall = () => {
    if (!workspacePath || !pendingUninstall) return;
    const item = pendingUninstall;
    setPendingUninstall(null);
    void runMutation(item.id, () =>
      pluginsService.uninstallPlugin({
        workspacePath,
        pluginName: item.name,
        marketplace: item.marketplace,
      }),
    );
  };

  const confirmRemoveMarketplace = () => {
    if (!workspacePath || !marketplaceToRemove) return;
    const id = marketplaceToRemove.id;
    setMarketplaceToRemove(null);
    void runMutation(`__remove__${id}`, () =>
      pluginsService.removeMarketplace({ workspacePath, marketplace: id }),
    );
  };

  const headerError =
    state.status === "ready"
      ? (overview?.marketplaces ?? []).find(
          (m) => m.lastRefreshFailure !== undefined && m.id !== "claude-plugins-official",
        )
      : undefined;

  if (!workspacePath) {
    return (
      <div className="flex h-full items-center justify-center px-6 py-10 text-center">
        <p className="text-ui-base text-foreground-subtle">{t("plugins.noWorkspace")}</p>
      </div>
    );
  }

  if (state.status === "loading") {
    return (
      <div role="status" className="flex h-full items-center justify-center gap-2 px-6 py-12 text-ui-base text-foreground-subtle">
        <LoaderCircle className="size-5 animate-spin" aria-hidden="true" />
        {t("common.loading")}
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6 py-10 text-center">
        <span className="text-ui-base font-medium text-foreground">{t("plugins.loadFailed")}</span>
        <span className="max-w-md text-ui-caption leading-relaxed text-foreground-subtle [overflow-wrap:anywhere]">
          {state.message}
        </span>
        <Button variant="secondary" size="sm" onClick={() => void load()}>
          {t("common.refresh")}
        </Button>
      </div>
    );
  }

  const capabilitySupported = overview?.capability.supported ?? false;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background" data-testid="plugin-store-root" data-view={view}>
      <ScrollFadeViewport ref={scrollRef} className="@container/plugin-store flex-1">
        <div className="mx-auto w-full max-w-4xl px-4 py-4 md:px-6 md:py-6">
          <div className="space-y-5">
            {view === "store" ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h1 data-testid="plugin-store-title" className="text-ui-xl font-semibold tracking-tight text-foreground">
                  {t("workspace.openPluginsSettings")}
                </h1>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    data-testid="plugin-store-refresh"
                    variant="secondary"
                    size="icon-md"
                    aria-label={refreshing ? t("plugins.refreshing") : t("plugins.refresh")}
                    title={refreshing ? t("plugins.refreshing") : t("plugins.refresh")}
                    onClick={() => void handleRefresh()}
                    disabled={refreshing}
                  >
                    <RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    data-testid="plugin-store-sources-open"
                    variant="secondary"
                    size="icon-md"
                    aria-label={t("plugins.sourcesTitle")}
                    title={t("plugins.sourcesTitle")}
                    onClick={() => setSourcesOpen(true)}
                  >
                    <Store className="size-3.5" aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    data-testid="plugin-store-create"
                    variant="secondary"
                    size="md"
                    onClick={() => {
                      setAddMarketplaceError(null);
                      setAddSourceOpen(true);
                    }}
                  >
                    {t("plugins.add")}
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    size="md"
                    data-testid="plugin-store-manage-open"
                    onClick={() => setView("manage")}
                  >
                    {t("plugins.manageInstalled")}
                  </Button>
                </div>
              </div>
            ) : null}

            {view !== "store" && view !== "detail" ? null : null}

            {headerError && !addSourceOpen ? (
              <div
                className="break-words rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-base text-destructive"
                data-testid="plugin-store-error"
              >
                {headerError.id}: {t("plugins.refreshFailedKeptSnapshot")}
              </div>
            ) : null}

            {!capabilitySupported ? (
              <div className="flex flex-col items-center gap-2 py-10 text-center">
                <Blocks className="mb-1 size-6 text-foreground-subtle" strokeWidth={1.6} aria-hidden="true" />
                <span className="text-ui-base font-medium text-foreground">{t("plugins.unavailable")}</span>
                <span className="max-w-sm text-ui-caption leading-relaxed text-foreground-subtle">
                  {t("plugins.unavailableDescription")}
                </span>
              </div>
            ) : view === "manage" ? (
              <div data-testid="plugin-store-manage" className="space-y-4">
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-md"
                    data-testid="plugin-store-manage-back"
                    aria-label={t("plugins.back")}
                    onClick={backToStore}
                  >
                    <ArrowLeft className="size-4" aria-hidden="true" />
                  </Button>
                  <h1 className="text-ui-xl font-semibold text-foreground">{t("plugins.manageInstalled")}</h1>
                  <span className="text-ui-sm text-foreground-subtlest">
                    {overview?.installedPlugins.length ?? 0}
                  </span>
                </div>
                <ManageInstalledList
                  items={items.filter((item) => item.installed)}
                  actions={actions}
                  onOpenDetail={openDetail}
                  onQueryChange={() => undefined}
                  query=""
                />
              </div>
            ) : view === "detail" && detailItem ? (
              <PluginStoreDetailView item={detailItem} actions={actions} onBack={backToStore} />
            ) : (
              <PluginStoreListView
                items={items}
                marketplaces={overview?.marketplaces ?? []}
                actions={actions}
                loading={refreshing || busyIds.has("__refresh__")}
                query={query}
                onQueryChange={setQuery}
                segment={segment}
                onSegmentChange={setSegment}
              />
            )}
          </div>
        </div>
      </ScrollFadeViewport>

      <PluginStoreSourcesDialog
        open={sourcesOpen}
        onClose={() => setSourcesOpen(false)}
        marketplaces={overview?.marketplaces ?? []}
        onUpdateMarketplace={(marketplace) => {
          void runMutation(`__update__${marketplace}`, () =>
            pluginsService.updateMarketplace({ workspacePath, marketplace }),
          );
        }}
        onRemoveMarketplace={setMarketplaceToRemove}
        isBusy={isBusy}
      />
      <AddMarketplaceSourceDialog
        open={addSourceOpen}
        onClose={() => setAddSourceOpen(false)}
        onAddMarketplace={handleAddMarketplace}
        error={addMarketplaceError}
        adding={busyIds.has("__add-marketplace__")}
      />
      <PluginUninstallConfirmDialog
        open={pendingUninstall !== null}
        pluginName={pendingUninstall?.displayName ?? ""}
        pending={pendingUninstall ? busyIds.has(pendingUninstall.id) : false}
        onCancel={() => setPendingUninstall(null)}
        onConfirm={confirmUninstall}
      />
      <ConfirmDialog
        open={marketplaceToRemove !== null}
        titleId="plugin-remove-marketplace-title"
        title={t("plugins.removeMarketplaceConfirmTitle")}
        description={t("plugins.removeMarketplaceConfirmBody")}
        confirmLabel={t("plugins.removeMarketplace")}
        destructive
        onConfirm={confirmRemoveMarketplace}
        onCancel={() => setMarketplaceToRemove(null)}
      />
    </div>
  );
}

function ManageInstalledList({
  items,
  actions,
  onOpenDetail,
}: {
  items: StorePluginItem[];
  actions: PluginStoreActions;
  onOpenDetail(pluginId: string): void;
  onQueryChange(query: string): void;
  query: string;
}) {
  if (items.length === 0) {
    return (
      <p className="rounded-xl border border-dashed border-border px-4 py-3 text-ui-base text-foreground-subtle">
        {t("plugins.emptyInstalled")}
      </p>
    );
  }
  const sorted = [...items].sort((a, b) => {
    const leftAt = a.info?.installedAt ?? "";
    const rightAt = b.info?.installedAt ?? "";
    if (leftAt !== rightAt) return rightAt.localeCompare(leftAt);
    return a.displayName.localeCompare(b.displayName);
  });
  const pendingUpdates = sorted.filter(hasInstallableUpdate);
  return (
    <div className="space-y-3">
      {pendingUpdates.length > 0 ? (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2">
          <span className="text-ui-base text-foreground">
            {t("plugins.updateAllHint", { count: pendingUpdates.length })}
          </span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            data-testid="plugin-settings-update-all"
            onClick={() => {
              for (const item of pendingUpdates) actions.onUpdate(item);
            }}
          >
            {t("plugins.updateAll", { count: pendingUpdates.length })}
          </Button>
        </div>
      ) : null}
      <div className="space-y-1">
        {sorted.map((item) => (
          <ManageRow key={item.id} item={item} actions={actions} onOpenDetail={onOpenDetail} />
        ))}
      </div>
    </div>
  );
}

function ManageRow({
  item,
  actions,
  onOpenDetail,
}: {
  item: StorePluginItem;
  actions: PluginStoreActions;
  onOpenDetail(pluginId: string): void;
}) {
  void onOpenDetail;
  return (
    <div
      className="flex items-center gap-3 rounded-xl px-2 py-2 transition-colors hover:bg-hover"
      data-testid="plugin-store-card"
      data-plugin-id={item.id}
    >
      <div className="min-w-0 flex-1">
        <div className="truncate text-ui-base font-medium text-foreground">{item.displayName}</div>
        <div className="truncate text-ui-caption text-foreground-subtle">
          {item.marketplace}
          {item.version ? ` · v${item.version}` : ""}
          {item.info?.installPath ? ` · ${item.info.installPath}` : ""}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {canUpdateItem(item) ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="rounded-full"
            disabled={actions.isBusy(item.id)}
            onClick={() => actions.onUpdate(item)}
          >
            {t("plugins.update")}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={actions.isBusy(item.id)}
          onClick={() => actions.onUninstall(item)}
        >
          {t("plugins.uninstall")}
        </Button>
      </div>
    </div>
  );
}
