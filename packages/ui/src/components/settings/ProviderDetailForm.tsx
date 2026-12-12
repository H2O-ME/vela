import { useEffect, useState } from "react";
import { Check, ChevronDown, Eye, EyeOff, Lock, RotateCcw, Trash2 } from "lucide-react";
import type {
  ModelsCatalogState,
  ProviderKind,
  ProviderModel,
  ProviderView,
} from "@vela/shared";
import { checkEndpointUrl } from "@vela/shared";
import { useVelaStore } from "../../store/StoreProvider.js";
import { t } from "../../i18n/messages.js";
import { describeError } from "../../lib/errors.js";
import { Button } from "../ui/button.js";
import {
  Field,
  ProviderGlyph,
  settingsInputClass,
  settingsSelectClass,
  Toggle,
} from "./SettingsControls.js";
import { ProviderModelList } from "./ProviderModelList.js";

const API_FORMAT_OPTIONS: Array<{ value: ProviderKind; labelId: "settings.modelProvider.apiFormat.chatCompletions" | "settings.modelProvider.apiFormat.anthropicMessages" }> = [
  { value: "openai-compatible", labelId: "settings.modelProvider.apiFormat.chatCompletions" },
  { value: "anthropic", labelId: "settings.modelProvider.apiFormat.anthropicMessages" },
];

/**
 * Provider 详情表单。
 *
 * 字段顺序照 ZCode `InlineEditableProviderCard`：名称 → Base URL → API 格式
 * → API Key → 模型列表。保存用一次 `provider.upsert` 写入整份配置，
 * 避免字段、模型开关分散保存产生半状态；删除是两步确认。
 */
export function ProviderDetailForm({
  provider,
  catalog,
  onSaved,
  onDeleted,
  onCancelDraft,
  onDirtyChange,
  highlightedSettingId,
}: {
  provider: ProviderView | null;
  /** 模型能力目录；未加载/不可用时模型表单退回手填（ZCode 智能配置不可用同行为）。 */
  catalog: ModelsCatalogState | null;
  onSaved(saved: ProviderView): void;
  onDeleted(): void;
  onCancelDraft(): void;
  /** 脏态上报：分区切换 / 返回工作区时由设置页弹「丢弃」确认（ZCode 同交互）。 */
  onDirtyChange?(dirty: boolean): void;
  /** 搜索定位目标字段 id（宿主 searchTarget 派生）。 */
  highlightedSettingId?: string | null;
}) {
  const saveProvider = useVelaStore((state) => state.saveProvider);
  const removeProvider = useVelaStore((state) => state.removeProvider);

  const [name, setName] = useState(provider?.name ?? "");
  const [kind, setKind] = useState<ProviderKind>(provider?.kind ?? "openai-compatible");
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? "");
  const [apiKey, setApiKey] = useState("");
  const [keyVisible, setKeyVisible] = useState(false);
  const [models, setModels] = useState<ProviderModel[]>(provider?.models ?? []);
  const [enabled, setEnabled] = useState(provider?.enabled ?? true);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const builtin = provider?.isBuiltin ?? false;
  const draft = provider === null;
  const dirty =
    draft ||
    name !== provider.name ||
    kind !== provider.kind ||
    baseUrl.trim() !== (provider.baseUrl ?? "") ||
    apiKey.trim().length > 0 ||
    enabled !== provider.enabled ||
    JSON.stringify(models) !== JSON.stringify(provider.models);

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  function reset(): void {
    if (!provider) return;
    setName(provider.name);
    setKind(provider.kind);
    setBaseUrl(provider.baseUrl ?? "");
    setApiKey("");
    setKeyVisible(false);
    setModels(provider.models);
    setEnabled(provider.enabled);
    setError(null);
    setSaved(false);
    setConfirmingDelete(false);
  }

  async function save(): Promise<void> {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError(t("vela.settings.providerNameRequired"));
      return;
    }
    const trimmedBaseUrl = baseUrl.trim();
    // 与服务端同一条校验（`checkEndpointUrl`）：UI 先拦一次给即时反馈，
    // 频道边界的 Zod 才是权威——renderer 是不可信的一侧。
    if (trimmedBaseUrl.length > 0) {
      const checked = checkEndpointUrl(trimmedBaseUrl);
      if (!checked.ok) {
        setError(
          checked.error === "unsupported_protocol"
            ? t("vela.settings.baseUrlInvalid")
            : checked.error === "credentials"
              ? t("vela.settings.baseUrlHasCredentials")
              : t("vela.settings.baseUrlMalformed"),
        );
        return;
      }
    }

    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const result = await saveProvider({
        ...(provider ? { id: provider.id } : {}),
        name: trimmedName,
        kind,
        baseUrl: trimmedBaseUrl.length > 0 ? trimmedBaseUrl : null,
        ...(apiKey.trim().length > 0 ? { apiKey: apiKey.trim() } : {}),
        models,
        enabled,
      });
      setApiKey("");
      setSaved(true);
      onSaved(result);
    } catch (saveError) {
      setError(describeError(saveError));
    } finally {
      setSaving(false);
    }
  }

  async function remove(): Promise<void> {
    if (!provider) return;
    setDeleting(true);
    setError(null);
    try {
      await removeProvider(provider.id);
      onDeleted();
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : String(deleteError));
      setDeleting(false);
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <header className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <ProviderGlyph name={draft ? t("vela.settings.providerNewTitle") : name} className="size-5" />
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-2">
              <h3 className="min-w-0 truncate text-ui-lg font-semibold text-[var(--color-foreground)]">
                {draft ? t("vela.settings.providerNewTitle") : name || provider.name}
              </h3>
              {builtin ? (
                <span className="shrink-0 rounded border border-[var(--color-border)] px-1.5 text-ui-xs text-[var(--color-foreground-subtle)]">
                  {t("vela.settings.providerBuiltinBadge")}
                </span>
              ) : null}
            </div>
            {draft ? (
              <p className="mt-0.5 max-w-md text-ui-sm leading-5 text-[var(--color-foreground-subtle)]">
                {t("settings.modelProvider.addProviderDescription")}
              </p>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {!draft ? (
            <div className="flex items-center gap-2 text-ui-sm text-[var(--color-foreground-subtle)]">
              {t("settings.modelProvider.enabled")}
              <Toggle
                checked={enabled}
                label={t("settings.modelProvider.enabled")}
                disabled={saving || deleting}
                onChange={(next) => {
                  setEnabled(next);
                  setSaved(false);
                }}
              />
            </div>
          ) : null}
          {!draft && !builtin ? (
            <Button
              variant="ghost"
              size="icon-sm"
              title={t("vela.settings.deleteProviderTitle")}
              aria-label={t("vela.settings.deleteProviderTitle")}
              className="hover:text-[var(--color-danger)]"
              onClick={() => {
                setConfirmingDelete(true);
                setSaved(false);
              }}
            >
              <Trash2 className="size-3.5" strokeWidth={1.8} />
            </Button>
          ) : null}
        </div>
      </header>

      <Field label={t("settings.modelProvider.name")} htmlFor="provider-name">
        <div className="relative">
          <input
            id="provider-name"
            value={name}
            disabled={builtin}
            onChange={(event) => {
              setName(event.target.value);
              setSaved(false);
            }}
            placeholder={t("settings.modelProvider.namePlaceholder")}
            className={settingsInputClass}
          />
          {builtin ? (
            <Lock className="pointer-events-none absolute right-3 top-1/2 size-3.5 -translate-y-1/2 text-[var(--color-foreground-subtlest)]" />
          ) : null}
        </div>
      </Field>

      <Field
        settingId="provider-base-url"
        searchHighlighted={highlightedSettingId === "provider-base-url"}
        label={t("settings.modelProvider.baseUrl")}
        htmlFor="provider-base-url"
        hint={t("vela.settings.providerBaseUrlHint")}
      >
        <input
          id="provider-base-url"
          value={baseUrl}
          onChange={(event) => {
            setBaseUrl(event.target.value);
            setSaved(false);
          }}
          placeholder={
            kind === "anthropic" ? "https://api.anthropic.com" : "https://api.openai.com/v1"
          }
          className={settingsInputClass}
        />
      </Field>

      <Field
        settingId="provider-api-format"
        searchHighlighted={highlightedSettingId === "provider-api-format"}
        label={t("settings.modelProvider.apiFormat")}
        htmlFor="provider-api-format"
        hint={builtin ? t("vela.settings.builtinApiFormatHint") : undefined}
      >
        <div className="relative">
          <select
            id="provider-api-format"
            value={kind}
            disabled={builtin}
            onChange={(event) => {
              setKind(event.target.value as ProviderKind);
              setSaved(false);
            }}
            className={settingsSelectClass}
          >
            {API_FORMAT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {t(option.labelId)}
              </option>
            ))}
          </select>
          <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 size-4 -translate-y-1/2 text-[var(--color-foreground-subtle)]" />
        </div>
      </Field>

      <Field
        settingId="provider-api-key"
        searchHighlighted={highlightedSettingId === "provider-api-key"}
        label={t("settings.modelProvider.apiKey")}
        htmlFor="provider-api-key"
      >
        <div className="relative">
          <input
            id="provider-api-key"
            type={keyVisible ? "text" : "password"}
            autoComplete="off"
            spellCheck={false}
            value={apiKey}
            onChange={(event) => {
              setApiKey(event.target.value);
              setSaved(false);
            }}
            placeholder={
              provider?.hasApiKey
                ? t("vela.settings.keySavedHint")
                : t("settings.modelProvider.apiKeyPlaceholder")
            }
            className={`${settingsInputClass} pr-10`}
          />
          <Button
            variant="ghost"
            size="icon-sm"
            title={keyVisible ? t("vela.settings.hideApiKey") : t("vela.settings.showApiKey")}
            aria-label={keyVisible ? t("vela.settings.hideApiKey") : t("vela.settings.showApiKey")}
            className="absolute right-1.5 top-1/2 -translate-y-1/2"
            onClick={() => setKeyVisible((visible) => !visible)}
          >
            {keyVisible ? (
              <EyeOff className="size-3.5" strokeWidth={1.8} />
            ) : (
              <Eye className="size-3.5" strokeWidth={1.8} />
            )}
          </Button>
        </div>
        <p className="mt-1 flex items-center gap-1.5 text-ui-xs text-[var(--color-foreground-subtlest)]">
          {provider?.apiKeyUnavailable ? (
            <span className="text-[var(--color-warning)]">{t("vela.error.credentialUnavailable")} 保存新密钥将替换此供应商的旧凭据。</span>
          ) : provider?.hasApiKey ? (
            <>
              <Check className="size-3 text-[var(--color-success)]" strokeWidth={2.5} />
              <span className="text-[var(--color-success)]">{t("vela.settings.configured")}</span>
            </>
          ) : (
            <span className="text-[var(--color-warning)]">{t("vela.settings.needsKey")}</span>
          )}
        </p>
      </Field>

      <div
        data-settings-row="provider-models"
        className={highlightedSettingId === "provider-models" ? "task-search-result-highlight rounded-md" : undefined}
      >
        <ProviderModelList
          models={models}
          catalog={catalog}
          provider={{ id: provider?.id ?? "", kind, name: name.trim() }}
          onChange={setModels}
          disabled={saving || deleting}
        />
      </div>

      {confirmingDelete && provider ? (
        <div className="rounded-xl border border-[var(--color-danger)]/30 bg-[var(--color-danger-surface)] p-3">
          <p className="text-ui-base font-medium text-[var(--color-foreground)]">
            {t("settings.modelProvider.deleteConfirmTitle", { name: provider.name })}
          </p>
          <p className="mt-1 text-ui-sm leading-5 text-[var(--color-foreground-subtle)]">
            {t("settings.modelProvider.deleteConfirmDescription")}
          </p>
          <div className="mt-2.5 flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setConfirmingDelete(false)}>
              {t("settings.modelProvider.cancel")}
            </Button>
            <Button
              variant="danger"
              size="sm"
              disabled={deleting}
              onClick={() => void remove()}
            >
              {t("settings.modelProvider.deleteConfirmAction")}
            </Button>
          </div>
        </div>
      ) : null}

      {error ? (
        <p className="rounded-lg border border-[var(--color-danger)]/30 bg-[var(--color-danger-surface)] px-3 py-2 text-ui-sm text-[var(--color-danger)]">
          {error}
        </p>
      ) : null}

      <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--color-border)]/60 pt-3">
        <span className="mr-auto min-w-0 text-ui-xs text-[var(--color-foreground-subtlest)]">
          {saved ? (
            <span className="text-[var(--color-success)]">
              {t("settings.modelProvider.providerSaveSuccess", { provider: name })}
            </span>
          ) : dirty ? (
            t("vela.settings.providerDirtyHint")
          ) : (
            t("vela.settings.providerSaveHint")
          )}
        </span>
        {draft ? (
          <Button variant="ghost" size="sm" onClick={onCancelDraft}>
            {t("settings.modelProvider.cancel")}
          </Button>
        ) : (
          <Button variant="ghost" size="sm" disabled={!dirty || saving} onClick={reset}>
            <RotateCcw className="size-3.5" strokeWidth={1.8} />
            {t("vela.settings.resetChanges")}
          </Button>
        )}
        <Button
          variant="primary"
          size="sm"
          disabled={saving || deleting || !name.trim() || !dirty}
          onClick={() => void save()}
        >
          {saving ? t("vela.settings.saving") : t("settings.modelProvider.save")}
        </Button>
      </footer>
    </div>
  );
}
