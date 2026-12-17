import { useEffect, useState } from "react";
import { Check, ChevronDown, Eye, EyeOff, KeyRound, LoaderCircle, Trash2 } from "lucide-react";
import { checkEndpointUrl, type ModelsCatalogState, type ProviderKind, type ProviderModel, type ProviderView } from "@vela/shared";
import { useVelaServices, useVelaStore } from "../../store/StoreProvider.js";
import { t } from "../../i18n/messages.js";
import { cn } from "../../lib/cn.js";
import { describeError } from "../../lib/errors.js";
import { Button } from "../ui/button.js";
import { ConfirmDialog } from "../ui/prompt-dialog.js";
import { Field, ProviderGlyph, settingsInputClass, settingsSelectClass, Toggle } from "./SettingsControls.js";
import { ProviderModelList } from "./ProviderModelList.js";

/**
 * ZCode `InlineEditableProviderCard` 的编辑边界。
 *
 * 头部（图标/名称/启停）→ 连接字段（Base URL / API 格式）→ API Key → 模型列表，
 * 单列堆叠；Host 仍只接收一次 upsert。
 */
export function ProviderDetailForm({ provider, catalog, onSaved, onDeleted, onCancelDraft, onDirtyChange, highlightedSettingId, searchNonce }: {
  provider: ProviderView | null;
  catalog: ModelsCatalogState | null;
  onSaved(saved: ProviderView): void;
  onDeleted(): void;
  onCancelDraft(): void;
  onDirtyChange(dirty: boolean): void;
  highlightedSettingId?: string | null;
  searchNonce?: number;
}) {
  const saveProvider = useVelaStore((state) => state.saveProvider);
  const removeProvider = useVelaStore((state) => state.removeProvider);
  const [name, setName] = useState(provider?.name ?? "");
  const [kind, setKind] = useState<ProviderKind>(provider?.kind ?? "openai-compatible");
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? "");
  const [apiKey, setApiKey] = useState("");
  const [enabled, setEnabled] = useState(provider?.enabled ?? true);
  const [modelEdits, setModels] = useState<ProviderModel[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const models = modelEdits ?? provider?.models ?? [];
  const connected = !!provider?.enabled && provider.hasApiKey;
  const { syncing, sync, refresh } = useProviderDiscovery(connected ? provider.id : undefined);
  const dirty = !provider || name !== provider.name || kind !== provider.kind || baseUrl.trim() !== (provider.baseUrl ?? "")
    || apiKey.trim().length > 0 || enabled !== provider.enabled || modelEdits !== null;
  const busy = saving || deleting;
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);

  function reset() {
    if (!provider) return onCancelDraft();
    setName(provider.name);
    setKind(provider.kind);
    setBaseUrl(provider.baseUrl ?? "");
    setApiKey("");
    setEnabled(provider.enabled);
    setModels(null);
    setError(null);
    setSaved(false);
  }

  async function save() {
    const url = baseUrl.trim();
    if (url) {
      const checked = checkEndpointUrl(url);
      if (!checked.ok) {
        setError(checked.error === "unsupported_protocol" ? t("vela.settings.baseUrlInvalid")
          : checked.error === "credentials" ? t("vela.settings.baseUrlHasCredentials") : t("vela.settings.baseUrlMalformed"));
        return;
      }
    }
    setSaving(true);
    setError(null);
    try {
      const result = await saveProvider({
        ...(provider ? { id: provider.id } : {}), name: name.trim(), kind, baseUrl: url || null, enabled,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}), models,
      });
      setApiKey("");
      setName(result.name);
      setBaseUrl(result.baseUrl ?? "");
      setModels(null);
      if (connected && (apiKey.trim() || provider.kind !== kind || provider.baseUrl !== result.baseUrl)) refresh();
      setSaved(true);
      onSaved(result);
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!provider) return;
    setDeleting(true);
    setError(null);
    try {
      await removeProvider(provider.id);
      onDeleted();
    } catch (cause) {
      setError(describeError(cause));
      setConfirmDelete(false);
      setDeleting(false);
    }
  }

  const status = provider?.apiKeyUnavailable ? "密钥不可用" : !provider?.hasApiKey ? "未配置密钥" : "已配置密钥";
  const title = provider?.name ?? t("vela.settings.providerNewTitle");
  return (
    <section className="@container/detail flex min-w-0 flex-col gap-3 p-4 pb-20 sm:p-6 sm:pb-24" aria-label={title}>
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <ProviderGlyph name={name || title} className="size-5 text-ui-caption" />
          <h3 className="min-w-0 truncate text-ui-lg font-semibold text-foreground" title={title}>{title}</h3>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {provider && (
            <Toggle
              checked={enabled}
              label={enabled ? `停用供应商 ${title}` : `启用供应商 ${title}`}
              disabled={busy}
              onChange={setEnabled}
            />
          )}
        </div>
      </div>

      <div className="space-y-3">
        <Field label={t("settings.modelProvider.name")} htmlFor="provider-name" settingId="provider-name" searchHighlighted={highlightedSettingId === "provider-name"}>
          <input id="provider-name" value={name} disabled={!!provider?.isBuiltin || busy} onChange={(e) => setName(e.target.value)}
            placeholder={t("settings.modelProvider.namePlaceholder")} className={settingsInputClass} />
        </Field>
        <div>
          <label htmlFor="provider-base-url" className="mb-1 block text-ui-base text-foreground-subtle">
            {t("settings.modelProvider.baseUrl")}
          </label>
          <input id="provider-base-url" data-settings-row="provider-base-url" tabIndex={-1} spellCheck={false} value={baseUrl}
            disabled={busy} onChange={(e) => setBaseUrl(e.target.value)}
            placeholder={kind === "anthropic" ? "https://api.anthropic.com" : "https://api.openai.com/v1"}
            className={cn(settingsInputClass, highlightedSettingId === "provider-base-url" && "task-search-result-highlight")} />
          <p className="mt-1.5 text-ui-sm text-foreground-subtle">{t("vela.settings.providerBaseUrlHint")}</p>
        </div>
        <div>
          <label htmlFor="provider-api-format" className="mb-1 block text-ui-base text-foreground-subtle">
            {t("settings.modelProvider.apiFormat")}
          </label>
          <div data-settings-row="provider-api-format" tabIndex={-1}
            className={cn("relative rounded-lg", highlightedSettingId === "provider-api-format" && "task-search-result-highlight")}>
            <select id="provider-api-format" value={kind} disabled={!!provider?.isBuiltin || busy}
              className={settingsSelectClass} onChange={(e) => setKind(e.target.value as ProviderKind)}>
              <option value="openai-compatible">OpenAI Chat Completions</option>
              <option value="anthropic">Anthropic Messages</option>
            </select>
            <ChevronDown className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-foreground-subtle" />
          </div>
        </div>
        <KeyField value={apiKey} onChange={setApiKey} provider={provider} disabled={busy} highlighted={highlightedSettingId === "provider-api-key"} />
      </div>

      <div className="min-w-0" data-settings-row="provider-models" tabIndex={-1}>
        <ProviderModelList models={models} catalog={catalog} provider={{ id: provider?.id ?? "", name: name.trim(), kind }}
          onChange={setModels} disabled={busy || syncing} onRefresh={connected ? refresh : undefined}
          sync={sync} syncing={syncing} dirty={dirty} highlighted={highlightedSettingId === "provider-models"} />
      </div>

      {error && <p role="alert" className="max-h-20 shrink-0 overflow-y-auto rounded-lg bg-danger-surface px-3 py-2 text-ui-sm text-destructive [overflow-wrap:anywhere]">{error}</p>}

      <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border pt-3">
        <span role="status" className="mr-auto min-w-0 text-ui-caption text-foreground-subtle">
          {dirty ? t("vela.settings.providerDirtyHint") : saved ? <span className="flex items-center gap-1"><Check className="size-4 text-success" />已保存</span>
            : provider ? `${status} · 已启用 ${models.filter((model) => model.enabled).length} 个模型` : null}
        </span>
        {provider && !provider.isBuiltin && (
          <Button variant="ghost" className="text-destructive hover:bg-danger-surface hover:text-destructive" disabled={busy} onClick={() => setConfirmDelete(true)}>
            <Trash2 className="size-3.5" />{t("vela.settings.deleteProviderTitle")}
          </Button>
        )}
        {dirty && <Button size="md" disabled={busy} onClick={reset}>{provider ? t("vela.settings.resetChanges") : t("settings.modelProvider.cancel")}</Button>}
        <Button variant="primary" size="md" className="min-w-20" disabled={busy || syncing || !name.trim() || !dirty} onClick={() => void save()}>
          {saving && <LoaderCircle className="size-4 motion-safe:animate-spin" />}
          {saving ? t("vela.settings.saving") : t("settings.modelProvider.save")}
        </Button>
      </div>

      <ConfirmDialog open={confirmDelete} titleId="delete-provider" destructive busy={deleting}
        title={t("settings.modelProvider.deleteConfirmTitle", { name: title })} description={t("settings.modelProvider.deleteConfirmDescription")}
        confirmLabel={t("settings.modelProvider.deleteConfirmAction")} onConfirm={() => void remove()} onCancel={() => setConfirmDelete(false)} />
    </section>
  );
}

function KeyField({ value, onChange, provider, disabled, highlighted }: {
  value: string; onChange(value: string): void; provider: ProviderView | null; disabled: boolean; highlighted: boolean;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div data-settings-row="provider-api-key" tabIndex={-1}
      className={cn("min-w-0 rounded-md", highlighted && "task-search-result-highlight")}>
      <label htmlFor="provider-api-key" className="mb-1 block text-ui-base text-foreground-subtle">API Key</label>
      <div className="relative">
        <input id="provider-api-key" type={visible ? "text" : "password"} autoComplete="off" spellCheck={false} value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)} placeholder={provider?.hasApiKey ? t("vela.settings.keySavedHint") : t("settings.modelProvider.apiKeyPlaceholder")}
          className={cn(settingsInputClass, "pr-10")} />
        <Button size="icon" aria-label={visible ? t("vela.settings.hideApiKey") : t("vela.settings.showApiKey")} className="absolute right-1 top-1/2 -translate-y-1/2" onClick={() => setVisible(!visible)}>
          {visible ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        </Button>
      </div>
      <p className="mt-2 flex items-start gap-1.5 text-ui-sm leading-5 text-foreground-subtle">
        <KeyRound className="mt-0.5 size-3.5 shrink-0" />
        {provider?.apiKeyUnavailable ? `${t("vela.error.credentialUnavailable")} 保存新密钥会替换旧凭据。` : "密钥保存在本机。保存连接后会自动拉取模型列表。"}
      </p>
    </div>
  );
}

/** 供应商切换时忽略旧请求，缓存和合并交给 Host。 */
function useProviderDiscovery(providerId: string | undefined) {
  const { providerService } = useVelaServices();
  const [attempt, setAttempt] = useState(0);
  const [sync, setSync] = useState("");
  const [syncing, setSyncing] = useState(false);
  useEffect(() => {
    if (!providerId) { setSync(""); setSyncing(false); return; }
    let active = true;
    setSyncing(true);
    void providerService.discoverModels({ providerId, force: attempt > 0 }).then((result) => {
      if (!active) return;
      setSync({
        ready: `已获取 ${result.count} 个模型，新模型默认停用`, changed: "配置已更新，请重新拉取",
        empty: "供应商没有返回模型，可手动添加", authentication: "认证失败，请检查密钥或模型列表权限",
        timeout: "拉取超时，已保留原列表", unavailable: "暂时无法拉取模型，已保留原列表",
        unsupported: "此接口不支持拉取模型，可手动添加",
      }[result.status]);
    }, () => { if (active) setSync("获取失败，已保留原列表"); })
      .finally(() => { if (active) setSyncing(false); });
    return () => { active = false; };
  }, [providerService, providerId, attempt]);
  return { syncing, sync, refresh: () => setAttempt((value) => value + 1) };
}
