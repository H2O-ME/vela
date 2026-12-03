import { useEffect, useMemo, useRef, useState } from "react";
import { Pencil, Plus, Trash2, X } from "lucide-react";
import type { ModelCatalogEntry, ModelsCatalogState, ProviderModel } from "@vela/shared";
import { cn } from "../../lib/cn.js";
import { t } from "../../i18n/messages.js";
import { resolveCatalogEntry } from "../../lib/modelCatalogMatch.js";
import { Button } from "../ui/button.js";
import { Field, formatContextWindow, settingsInputClass, Toggle } from "./SettingsControls.js";

/**
 * Provider 的模型列表编辑。
 *
 * 与 ZCode `ProviderModelsSection` + `ProviderModelMetadataDialog` 的分工一致：
 * 列表行只读展示与启停，字段编辑在独立编辑区完成——避免在一个 8px 高的行里
 * 塞四个输入框，也避免"编辑到一半滚动走"导致草稿丢失。
 *
 * 开关与字段修改都留在本地草稿里，由外层「保存」一次性 upsert：
 * Vela 的 provider.upsert 以整个 models 数组为写入单位，分散保存会产生
 * "开关已生效、字段未生效"的半状态。
 */
export function ProviderModelList({
  models,
  catalog,
  provider,
  onChange,
  disabled = false,
}: {
  models: ProviderModel[];
  /** 模型能力目录；缺目录时编辑表单退回全手填（ZCode 智能配置不可用同行为）。 */
  catalog: ModelsCatalogState | null;
  /** 当前编辑的 Provider 身份（id/kind/name）：跨 provider 同名模型靠它消歧。 */
  provider?: { id: string; kind: string; name: string } | null;
  onChange(models: ProviderModel[]): void;
  disabled?: boolean;
}) {
  const [editing, setEditing] = useState<{ index: number | null; draft: ProviderModel } | null>(
    null,
  );

  function startAdd(): void {
    setEditing({
      index: null,
      draft: { id: "", name: "", contextWindow: null, supportsTools: true, enabled: true },
    });
  }

  function commit(draft: ProviderModel): string | null {
    if (!editing) return null;
    const id = draft.id.trim();
    if (!id) return t("settings.modelProvider.modelMetadata.invalid.id");
    if (
      models.some((model, index) => index !== editing.index && model.id.trim() === id)
    ) {
      return t("vela.settings.modelIdDuplicate");
    }
    const next: ProviderModel = { ...draft, id, name: draft.name.trim() || id };
    onChange(
      editing.index === null
        ? [...models, next]
        : models.map((model, index) => (index === editing.index ? next : model)),
    );
    setEditing(null);
    return null;
  }

  return (
    <section className="min-w-0">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-ui-base font-semibold text-[var(--color-foreground)]">
            {t("settings.modelProvider.models")}
          </h3>
          <p className="text-ui-xs text-[var(--color-foreground-subtlest)]">
            {t("settings.modelProvider.modelsCount", { count: models.length })}
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={startAdd} disabled={disabled || editing !== null}>
          <Plus className="size-3.5" strokeWidth={1.8} />
          {t("settings.modelProvider.addModel")}
        </Button>
      </div>

      {models.length === 0 && !editing ? (
        <p className="rounded-lg border border-dashed border-[var(--color-border)] px-3 py-4 text-ui-sm leading-relaxed text-[var(--color-foreground-subtlest)]">
          {t("settings.modelProvider.modelsEmpty")}
        </p>
      ) : (
        <div className="flex flex-col gap-1.5">
          {models.map((model, index) => {
            const context = formatContextWindow(model.contextWindow);
            return (
              <div
                key={`${model.id}-${String(index)}`}
                className="flex min-h-9 items-center gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] px-2.5 py-1.5"
              >
                <Toggle
                  checked={model.enabled}
                  label={t("vela.settings.modelEnable")}
                  disabled={disabled}
                  onChange={(enabled) =>
                    onChange(
                      models.map((entry, entryIndex) =>
                        entryIndex === index ? { ...entry, enabled } : entry,
                      ),
                    )
                  }
                />
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span
                    className={cn(
                      "max-w-full truncate text-ui-base",
                      model.enabled
                        ? "text-[var(--color-foreground)]"
                        : "text-[var(--color-foreground-subtlest)]",
                    )}
                  >
                    {model.name}
                  </span>
                  <span className="max-w-full truncate font-mono text-ui-xs text-[var(--color-foreground-subtlest)]">
                    {model.id}
                  </span>
                  {context ? (
                    <span className="rounded border border-[var(--color-border)] px-1.5 text-ui-xs text-[var(--color-foreground-subtle)]">
                      {context}
                    </span>
                  ) : null}
                  {!model.supportsTools ? (
                    <span className="text-ui-xs text-[var(--color-foreground-subtlest)]">
                      {t("vela.settings.modelNoTools")}
                    </span>
                  ) : null}
                </div>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  title={t("settings.modelProvider.edit")}
                  aria-label={t("settings.modelProvider.edit")}
                  disabled={disabled || editing !== null}
                  onClick={() => setEditing({ index, draft: { ...model } })}
                >
                  <Pencil className="size-3.5" strokeWidth={1.8} />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  title={t("settings.modelProvider.delete")}
                  aria-label={t("settings.modelProvider.delete")}
                  disabled={disabled || editing !== null}
                  className="hover:text-[var(--color-danger)]"
                  onClick={() =>
                    onChange(models.filter((_, entryIndex) => entryIndex !== index))
                  }
                >
                  <Trash2 className="size-3.5" strokeWidth={1.8} />
                </Button>
              </div>
            );
          })}
        </div>
      )}

      {editing ? (
        <ModelEditor
          key={editing.index === null ? "new" : String(editing.index)}
          initial={editing.draft}
          editing={editing.index !== null}
          catalog={catalog}
          provider={provider}
          onCancel={() => setEditing(null)}
          onSubmit={commit}
        />
      ) : null}
    </section>
  );
}

function ModelEditor({
  initial,
  editing,
  catalog,
  provider,
  onSubmit,
  onCancel,
}: {
  initial: ProviderModel;
  editing: boolean;
  catalog: ModelsCatalogState | null;
  provider?: { id: string; kind: string; name: string } | null;
  onSubmit(draft: ProviderModel): string | null;
  onCancel(): void;
}) {
  const [id, setId] = useState(initial.id);
  const [name, setName] = useState(initial.name);
  const [contextWindow, setContextWindow] = useState(
    initial.contextWindow === null ? "" : String(initial.contextWindow),
  );
  const [maxOutputTokens, setMaxOutputTokens] = useState(
    initial.maxOutputTokens === undefined ? "" : String(initial.maxOutputTokens),
  );
  const [supportsTools, setSupportsTools] = useState(initial.supportsTools);
  // 照 ZCode `optionSpecs.reasoningLevel.values`：模型声明的可选推理档位，
  // 逗号分隔录入；留空 = 能力未知（子智能体设置页据此隐藏档位控件）。
  const [thoughtLevels, setThoughtLevels] = useState(
    (initial.thoughtLevels ?? []).join(", "),
  );
  const [enabled, setEnabled] = useState(initial.enabled);
  const [error, setError] = useState<string | null>(null);

  /**
   * 目录推荐值。照 ZCode `projectModelDraft()`：只投影到用户未改过的控件，
   * 已填的值不放推荐覆盖。Vela 没有 Personal Config Rules，推荐源换成用户授权的
   * models.dev 目录；ZCode 自己的 models.dev 源已于 2026-08-24 退役。
   * 同名模型会出现在多个目录 provider 下，先按当前 Provider 的 id/kind/name
   * 消歧，仍不唯一才放弃推荐（`resolveCatalogEntry`，不猜）。
   */
  const recommended = useMemo<ModelCatalogEntry | undefined>(() => {
    if (!catalog || catalog.status !== "ready") return undefined;
    return resolveCatalogEntry({
      catalog: catalog.entries,
      modelId: id,
      providerId: provider?.id ?? null,
      providerKind: provider?.kind ?? null,
      providerName: provider?.name ?? null,
    });
  }, [catalog, id, provider?.id, provider?.kind, provider?.name]);

  const autoAppliedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!recommended) return;
    const key = `${recommended.providerId}\0${recommended.modelId}`;
    if (autoAppliedFor.current === key) return;
    autoAppliedFor.current = key;
    if (!name.trim()) setName(recommended.name);
    if (contextWindow.trim() === "" && recommended.contextWindow != null) {
      setContextWindow(String(recommended.contextWindow));
    }
    if (maxOutputTokens.trim() === "" && recommended.maxOutputTokens != null) {
      setMaxOutputTokens(String(recommended.maxOutputTokens));
    }
    if (thoughtLevels.trim() === "" && recommended.reasoningLevels?.length) {
      setThoughtLevels(recommended.reasoningLevels.join(", "));
    }
  }, [recommended, name, contextWindow, maxOutputTokens, thoughtLevels]);

  /** 显式「全部应用推荐值」：覆盖空字段之外的当前值，用于用户主动采纳目录。 */
  function applyRecommended(): void {
    if (!recommended) return;
    setName(recommended.name);
    if (recommended.contextWindow != null) {
      setContextWindow(String(recommended.contextWindow));
    }
    if (recommended.maxOutputTokens != null) {
      setMaxOutputTokens(String(recommended.maxOutputTokens));
    }
    if (recommended.reasoningLevels?.length) {
      setThoughtLevels(recommended.reasoningLevels.join(", "));
    }
  }

  function submit(): void {
    const rawContext = contextWindow.trim();
    const parsedContext = rawContext === "" ? null : Number(rawContext);
    if (
      parsedContext !== null &&
      (!Number.isInteger(parsedContext) || parsedContext <= 0)
    ) {
      setError(t("settings.modelProvider.modelMetadata.invalid.contextWindow"));
      return;
    }
    const rawOutput = maxOutputTokens.trim();
    const parsedOutput = rawOutput === "" ? undefined : Number(rawOutput);
    if (
      parsedOutput !== undefined &&
      (!Number.isInteger(parsedOutput) || parsedOutput <= 0)
    ) {
      setError(t("settings.modelProvider.modelMetadata.invalid.contextWindow"));
      return;
    }
    const levels = thoughtLevels
      .split(/[,\s]+/u)
      .map((item) => item.trim())
      .filter(Boolean);
    const nextError = onSubmit({
      id,
      name,
      contextWindow: parsedContext,
      supportsTools,
      enabled,
      ...(parsedOutput !== undefined ? { maxOutputTokens: parsedOutput } : {}),
      // 空数组 = 已知没有档位；undefined = 能力未知。这里按用户是否填过区分
      // （照 ZCode `values === undefined` 与 `[]` 的语义差异）。
      ...(thoughtLevels.trim().length > 0 ? { thoughtLevels: levels } : {}),
    });
    setError(nextError);
  }

  return (
    <div className="mt-2 rounded-xl border border-[var(--color-border-hover)] bg-[var(--color-surface)] p-3">
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <h4 className="text-ui-sm font-semibold text-[var(--color-foreground)]">
          {editing ? t("vela.settings.modelEditorTitle") : t("settings.modelProvider.addModel")}
        </h4>
        <Button
          variant="ghost"
          size="icon-sm"
          title={t("common.close")}
          aria-label={t("common.close")}
          onClick={onCancel}
        >
          <X className="size-3.5" strokeWidth={1.8} />
        </Button>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={t("settings.modelProvider.modelId")}>
          <input
            autoFocus
            value={id}
            onChange={(event) => setId(event.target.value)}
            placeholder={t("vela.settings.modelIdPlaceholder")}
            className={settingsInputClass}
          />
        </Field>
        <Field
          label={t("settings.modelProvider.modelDisplayName")}
          hint={t("vela.settings.modelNamePlaceholder")}
        >
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={recommended?.name ?? t("vela.settings.modelNamePlaceholder")}
            className={settingsInputClass}
          />
        </Field>
        <Field
          label={t("settings.modelProvider.contextWindow")}
          hint={t("vela.settings.contextWindowPlaceholder")}
        >
          <input
            value={contextWindow}
            inputMode="numeric"
            onChange={(event) => setContextWindow(event.target.value)}
            placeholder={
              recommended?.contextWindow != null
                ? String(recommended.contextWindow)
                : "128000"
            }
            className={settingsInputClass}
          />
        </Field>
        <Field
          label={t("vela.settings.maxOutputTokens")}
          hint={t("vela.settings.maxOutputTokensPlaceholder")}
        >
          <input
            value={maxOutputTokens}
            inputMode="numeric"
            onChange={(event) => setMaxOutputTokens(event.target.value)}
            placeholder={
              recommended?.maxOutputTokens != null
                ? String(recommended.maxOutputTokens)
                : "128000"
            }
            className={settingsInputClass}
          />
        </Field>
        <Field
          label={t("chat.toolbar.thoughtLevel.label")}
          hint={t("vela.settings.thoughtLevelsPlaceholder")}
        >
          <input
            value={thoughtLevels}
            onChange={(event) => setThoughtLevels(event.target.value)}
            placeholder={
              recommended?.reasoningLevels?.length
                ? recommended.reasoningLevels.join(", ")
                : "minimal, low, medium, high, xhigh"
            }
            className={settingsInputClass}
          />
        </Field>
        <div className="flex flex-col justify-end gap-2 pb-1">
          <label className="flex items-center justify-between gap-3 text-ui-base text-[var(--color-foreground-subtle)]">
            {t("vela.settings.modelTools")}
            <Toggle
              checked={supportsTools}
              label={t("vela.settings.modelTools")}
              onChange={setSupportsTools}
            />
          </label>
          <label className="flex items-center justify-between gap-3 text-ui-base text-[var(--color-foreground-subtle)]">
            {t("settings.modelProvider.enabled")}
            <Toggle
              checked={enabled}
              label={t("vela.settings.modelEnable")}
              onChange={setEnabled}
            />
          </label>
        </div>
      </div>

      {catalog?.status === "unavailable" ? (
        <p className="mt-2 text-ui-xs text-[var(--color-foreground-subtlest)]">
          {t("vela.settings.modelCatalog.unavailable")}
        </p>
      ) : recommended ? (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] px-2.5 py-1.5">
          <span className="min-w-0 truncate text-ui-xs text-[var(--color-foreground-subtle)]">
            {t("vela.settings.modelCatalog.recommended", { provider: recommended.providerId })}
          </span>
          <Button variant="ghost" size="sm" onClick={applyRecommended}>
            {t("vela.settings.modelCatalog.apply")}
          </Button>
        </div>
      ) : null}

      {error ? <p className="mt-2 text-ui-xs text-[var(--color-danger)]">{error}</p> : null}

      <div className="mt-3 flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onCancel}>
          {t("settings.modelProvider.cancel")}
        </Button>
        <Button variant="primary" size="sm" onClick={submit}>
          {t("settings.modelProvider.save")}
        </Button>
      </div>
    </div>
  );
}
