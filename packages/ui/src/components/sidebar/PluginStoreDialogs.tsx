/**
 * 插件市场独立弹窗（照 ZCode 的 PluginStoreSourcesDialog /
 * AddMarketplaceSourceDialog / PluginUninstallConfirmDialog 结构；
 * Vela 无 Radix Dialog、组件目录选择与拖拽路径解析，本地路径只接
 * 文本输入——偏离见 docs/zcode-deviations.md #25）。
 */
import { useEffect, useId, useRef, useState } from "react";
import { AlertTriangle, LoaderCircle, Plus, RefreshCw, Trash2 } from "lucide-react";
import type { PluginMarketplaceSummary } from "@vela/shared";
import { cn } from "../../lib/cn.js";
import { t } from "../../i18n/messages.js";
import { Button } from "../ui/button.js";
import { ConfirmDialog, DialogShell } from "../ui/prompt-dialog.js";
import {
  formatSourceTime,
  isRemovableMarketplace,
  sortMarketplaceSources,
} from "./PluginStorePage.js";

export function PluginStoreSourcesDialog({
  open,
  onClose,
  marketplaces,
  onUpdateMarketplace,
  onRemoveMarketplace,
  isBusy,
}: {
  open: boolean;
  onClose(): void;
  marketplaces: PluginMarketplaceSummary[];
  onUpdateMarketplace(marketplace: string): void;
  onRemoveMarketplace(marketplace: PluginMarketplaceSummary): void;
  isBusy(key: string): boolean;
}) {
  const sortedMarketplaces = sortMarketplaceSources(marketplaces);
  return (
    <DialogShell
      open={open}
      onCancel={onClose}
      labelledBy="plugin-store-sources-title"
      className="w-[min(480px,calc(100vw-2rem))] max-w-none p-0"
    >
      <div className="flex flex-col">
        <div className="border-b border-border px-5 py-4">
          <h2 id="plugin-store-sources-title" className="text-ui-lg font-medium text-foreground">
            {t("plugins.sourcesTitle")}
          </h2>
        </div>
        <div className="max-h-[min(420px,60vh)] space-y-1 overflow-y-auto p-3">
          {sortedMarketplaces.length === 0 ? (
            <p className="px-1 py-2 text-ui-base text-foreground-subtle">
              {t("plugins.sourcesEmpty")}
            </p>
          ) : (
            sortedMarketplaces.map((marketplace) => {
              const updating = isBusy(`__update__${marketplace.id}`);
              const removing = isBusy(`__remove__${marketplace.id}`);
              const showFailure =
                marketplace.lastRefreshFailure !== undefined &&
                marketplace.id !== "claude-plugins-official";
              return (
                <div
                  key={marketplace.id}
                  data-testid="plugin-store-source-row"
                  data-marketplace-id={marketplace.id}
                  className="flex items-center gap-3 rounded-lg px-2 py-2 transition-colors hover:bg-hover"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate text-ui-base font-medium text-foreground">
                        {marketplace.name}
                      </span>
                      {marketplace.isOfficial ? (
                        <span className="shrink-0 rounded-full bg-selected px-1.5 py-0.5 text-ui-xs text-selected-foreground">
                          {t("plugins.official")}
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-0.5 truncate text-ui-base text-foreground-subtle">
                      {t("plugins.sourcesPluginCount", { count: marketplace.pluginCount })}
                      {marketplace.lastUpdated
                        ? ` · ${t("plugins.sourcesLastUpdated", {
                            time: formatSourceTime(marketplace.lastUpdated),
                          })}`
                        : ""}
                    </div>
                    {showFailure && marketplace.lastRefreshFailure ? (
                      <div
                        className="mt-1 flex min-w-0 items-start gap-1 text-ui-base text-destructive"
                        data-testid="plugin-store-source-refresh-failure"
                      >
                        <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                        <span className="min-w-0 break-words">
                          {t("plugins.sourcesRefreshFailed", {
                            time: formatSourceTime(marketplace.lastRefreshFailure.failedAt),
                          })}
                          {`: ${marketplace.lastRefreshFailure.message}`}
                        </span>
                      </div>
                    ) : null}
                  </div>
                  <Button
                    type="button"
                    data-testid="plugin-store-source-update"
                    data-marketplace-id={marketplace.id}
                    variant="ghost"
                    size="icon-md"
                    aria-label={t("plugins.sourcesUpdate")}
                    title={t("plugins.sourcesUpdate")}
                    disabled={updating}
                    onClick={() => onUpdateMarketplace(marketplace.id)}
                  >
                    <RefreshCw
                      className={cn("size-3.5", updating && "animate-spin")}
                      aria-hidden="true"
                    />
                  </Button>
                  {isRemovableMarketplace(marketplace) ? (
                    <Button
                      type="button"
                      data-testid="plugin-store-source-remove"
                      data-marketplace-id={marketplace.id}
                      variant="ghost"
                      size="icon-md"
                      className="text-destructive hover:bg-danger-surface hover:text-destructive"
                      aria-label={t("plugins.removeMarketplace")}
                      title={t("plugins.removeMarketplace")}
                      disabled={removing}
                      onClick={() => onRemoveMarketplace(marketplace)}
                    >
                      {removing ? (
                        <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Trash2 className="size-3.5" aria-hidden="true" />
                      )}
                    </Button>
                  ) : null}
                </div>
              );
            })
          )}
        </div>
      </div>
    </DialogShell>
  );
}

function RiskCheckbox({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean;
  onChange(checked: boolean): void;
  disabled: boolean;
  label: string;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-2">
      <button
        type="button"
        id={id}
        role="checkbox"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        data-testid="plugin-store-add-source-risk-acknowledgement"
        onClick={() => onChange(!checked)}
        className={cn(
          "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-sm border transition-colors",
          checked
            ? "border-primary bg-primary text-primary-foreground"
            : "border-input-border bg-input text-transparent",
          disabled && "cursor-not-allowed opacity-50",
        )}
      >
        <svg viewBox="0 0 16 16" className="size-3.5" fill="none" aria-hidden="true">
          <path
            d="M3.5 8.5 6.5 11.5 12.5 5"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      <label htmlFor={id} className="min-w-0 text-ui-base font-normal leading-relaxed text-foreground-subtle">
        {label}
      </label>
    </div>
  );
}

export function AddMarketplaceSourceDialog({
  open,
  onClose,
  onAddMarketplace,
  error,
  adding,
}: {
  open: boolean;
  onClose(): void;
  onAddMarketplace(source: string): Promise<boolean>;
  error: string | null;
  adding: boolean;
}) {
  const [source, setSource] = useState("");
  const [riskAcknowledged, setRiskAcknowledged] = useState(false);
  const compositionActiveRef = useRef(false);
  const pendingRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const trimmedSource = source.trim();

  useEffect(() => {
    if (!open) setRiskAcknowledged(false);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const handleAdd = async () => {
    if (!riskAcknowledged || trimmedSource.length === 0 || adding || pendingRef.current) return;
    pendingRef.current = true;
    try {
      const added = await onAddMarketplace(trimmedSource);
      if (added) {
        setSource("");
        onClose();
      }
    } finally {
      pendingRef.current = false;
    }
  };

  return (
    <DialogShell
      open={open}
      onCancel={onClose}
      labelledBy="plugin-store-add-source-title"
      className="w-[min(420px,calc(100vw-2rem))] max-w-none p-5"
    >
      <div data-testid="plugin-store-add-source-dialog" className="space-y-4">
        <h2 id="plugin-store-add-source-title" className="text-ui-lg font-medium text-foreground">
          {t("plugins.addMarketplace")}
        </h2>
        <p
          data-testid="plugin-store-add-source-risk-warning"
          className="rounded-xl bg-warning-surface p-3 text-ui-base text-warning"
        >
          {t("plugins.addMarketplaceRiskWarning")}
        </p>
        {error ? (
          <div
            className="max-h-[min(240px,40vh)] min-w-0 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-base text-destructive"
            data-testid="plugin-store-add-source-error"
            role="alert"
          >
            {error}
          </div>
        ) : null}
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void handleAdd();
          }}
        >
          <label className="sr-only" htmlFor="plugin-store-add-source-input">
            {t("plugins.addMarketplacePlaceholder")}
          </label>
          <input
            id="plugin-store-add-source-input"
            ref={inputRef}
            type="text"
            data-testid="plugin-store-add-source-input"
            autoFocus
            value={source}
            onChange={(event) => setSource(event.target.value)}
            onCompositionStart={() => {
              compositionActiveRef.current = true;
            }}
            onCompositionEnd={() => {
              compositionActiveRef.current = false;
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              if (compositionActiveRef.current || event.nativeEvent.isComposing) return;
              event.preventDefault();
              void handleAdd();
            }}
            placeholder={t("plugins.addMarketplacePlaceholder")}
            className="h-9 w-full min-w-0 rounded-lg border border-input-border bg-input px-3 text-ui-base text-foreground placeholder:text-foreground-subtlest outline-none transition-[border-color,box-shadow] duration-150 hover:border-input-border-hover focus:border-input-border-focused focus:ring-2 focus:ring-ring/15 disabled:opacity-60"
          />
          <p className="mt-2 text-ui-base text-foreground-subtle">
            {t("plugins.addMarketplaceHint")}
          </p>
          <div className="mt-4">
            <RiskCheckbox
              checked={riskAcknowledged}
              onChange={setRiskAcknowledged}
              disabled={adding}
              label={t("plugins.addMarketplaceRiskAcknowledgement")}
            />
          </div>
          <div className="mt-5 flex justify-end gap-2">
            <Button
              type="button"
              data-testid="plugin-store-add-source-submit"
              variant="primary"
              size="md"
              disabled={!riskAcknowledged || trimmedSource.length === 0 || adding}
              onClick={() => void handleAdd()}
            >
              {adding ? (
                <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Plus className="size-3.5" aria-hidden="true" />
              )}
              {t("plugins.add")}
            </Button>
          </div>
        </form>
      </div>
    </DialogShell>
  );
}

export function PluginUninstallConfirmDialog({
  open,
  pluginName,
  pending,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  pluginName: string;
  pending: boolean;
  onCancel(): void;
  onConfirm(): void;
}) {
  return (
    <ConfirmDialog
      open={open}
      titleId="plugin-uninstall-title"
      title={t("plugins.uninstallConfirmTitle", { name: pluginName })}
      description={t("plugins.uninstallConfirmBody", { name: pluginName })}
      confirmLabel={pending ? t("plugins.uninstalling") : t("plugins.uninstall")}
      destructive
      busy={pending}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}
