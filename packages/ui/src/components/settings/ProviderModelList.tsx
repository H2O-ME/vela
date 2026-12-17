import { useState } from "react";
import { Box, ChevronRight, Pencil, Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import {
  catalogCapabilities, contextWindowSource, DEFAULT_CONTEXT_WINDOW, effectiveModel, resolveCatalogEntry,
  type ModelsCatalogState, type ProviderModel,
} from "@vela/shared";
import { cn } from "../../lib/cn.js";
import { t } from "../../i18n/messages.js";
import { Button } from "../ui/button.js";
import { ConfirmDialog, DialogShell } from "../ui/prompt-dialog.js";
import { Field, formatContextWindow, settingsInputClass, Toggle } from "./SettingsControls.js";

const sourceLabels = { manual: "手动", provider: "供应商", catalog: "能力目录", estimate: "估算" };

type Props = {
  models: ProviderModel[];
  catalog: ModelsCatalogState | null;
  provider: { id: string; kind: string; name: string };
  onChange(models: ProviderModel[]): void;
  disabled: boolean;
  dirty: boolean;
  syncing: boolean;
  sync: string;
  highlighted: boolean;
  onRefresh?: () => void;
};

/**
 * 对应 ZCode `ProviderModelsSection`：标题 + 添加模型，下面是
 * `rounded-lg border border-input-border bg-input` 的紧凑模型行。
 * 搜索和「拉取模型」是 Vela 的补充能力，收在同一行右侧。
 */
export function ProviderModelList(props: Props) {
  const { models, onChange, disabled, onRefresh, syncing, sync, dirty } = props;
  const [editing, setEditing] = useState<ProviderModel | null>(null);
  const [removing, setRemoving] = useState<ProviderModel | null>(null);
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const visible = models.filter((model) => !needle || model.id.toLowerCase().includes(needle) || model.name.toLowerCase().includes(needle));
  const canEnable = visible.some((model) => !model.enabled);
  function enable(group: ProviderModel[], enabled: boolean) {
    const ids = new Set(group.map((model) => model.id));
    onChange(models.map((model) => ids.has(model.id) ? { ...model, enabled } : model));
  }
  return (
    <div className={cn("min-w-0", props.highlighted && "task-search-result-highlight")}>
      <div className="mb-1 flex flex-wrap items-center justify-between gap-3">
        <span className="text-ui-base text-foreground-subtle">{t("settings.modelProvider.models")}</span>
        <div className="flex flex-wrap items-center gap-2">
          {models.length > 0 && (
            <div className="relative min-w-0 w-44">
              <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-foreground-subtle" />
              <input type="search" aria-label="搜索模型" placeholder="搜索模型"
                value={query} onChange={(e) => setQuery(e.target.value)}
                className={cn(settingsInputClass, "h-8 rounded-lg pl-8 pr-2 text-ui-sm [&::-webkit-search-cancel-button]:appearance-none")} />
            </div>
          )}
          {onRefresh && (
            <Button size="icon-md" variant="outline" disabled={disabled || dirty}
              aria-label="拉取模型" title={dirty ? "保存修改后可重新拉取" : "从此供应商拉取模型"} onClick={onRefresh}>
              <RefreshCw className={cn("size-3.5", syncing && "motion-safe:animate-spin")} />
            </Button>
          )}
          <Button size="md" variant="secondary" className="rounded-lg" disabled={disabled}
            onClick={() => setEditing({ id: "", name: "", contextWindow: null, enabled: true, supportsTools: true })}>
            <Plus className="size-4" />{t("settings.modelProvider.addModel")}
          </Button>
        </div>
      </div>

      {models.length > 0 ? (
        <div className="overflow-hidden rounded-lg border border-input-border bg-input">
          {visible.length ? visible.map((model, index) => {
            const limit = effectiveModel(model).contextWindow ?? DEFAULT_CONTEXT_WINDOW;
            const source = sourceLabels[contextWindowSource(model)];
            return (
              <div key={model.id}>
                {index > 0 ? <div className="h-px bg-border/50" aria-hidden="true" /> : null}
                <div className="flex min-w-0 items-center gap-2 px-3 py-2">
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <button type="button" disabled={disabled} onClick={() => setEditing(model)}
                      title={model.id} className="min-w-0 truncate text-left font-mono text-ui-base text-foreground hover:underline">
                      {model.id}
                    </button>
                    {model.name && model.name !== model.id && (
                      <span className="hidden min-w-0 truncate text-ui-sm text-foreground-subtle @min-[28rem]/detail:inline">
                        {model.name}
                      </span>
                    )}
                    <span className="inline-flex h-5 max-w-20 shrink-0 items-center truncate rounded-md border border-border bg-surface px-1.5 font-mono text-ui-sm text-foreground-subtle"
                      title={`上下文窗口 · ${limit.toLocaleString()} tokens · ${source}`}>
                      {formatContextWindow(limit)}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button size="icon-sm" variant="ghost" disabled={disabled} title="编辑模型" aria-label={`编辑 ${model.name}`}
                      onClick={() => setEditing(model)}>
                      <Pencil className="size-3.5" />
                    </Button>
                    <Button size="icon-sm" variant="ghost" disabled={disabled} title="移除模型" aria-label={`移除 ${model.name}`}
                      className="hover:text-destructive" onClick={() => setRemoving(model)}>
                      <Trash2 className="size-3.5" />
                    </Button>
                    <Toggle label={`启用 ${model.name}`} checked={model.enabled} disabled={disabled} onChange={(next) => enable([model], next)} />
                  </div>
                </div>
              </div>
            );
          }) : (
            <div className="flex flex-col items-center gap-2 px-4 py-8 text-center text-ui-caption text-foreground-subtle">
              <Box aria-hidden className="size-6" strokeWidth={1.5} />
              <p role="status">没有匹配的模型</p>
              <Button size="sm" onClick={() => setQuery("")}>清空搜索</Button>
            </div>
          )}
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-dashed border-border">
          <div className="flex flex-col items-center justify-center gap-3 px-4 py-8 text-center">
            <Box aria-hidden className="size-6 text-foreground-subtle" strokeWidth={1.5} />
            <p role="status" className="text-ui-base text-foreground-subtle">
              {syncing ? "正在拉取模型…" : onRefresh ? "暂无模型，可以重新拉取或手动添加。" : "保存连接后会自动拉取模型，也可以手动添加。"}
            </p>
          </div>
        </div>
      )}

      {models.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button size="xs" className="px-1 text-foreground hover:underline" disabled={disabled} onClick={() => enable(visible, canEnable)}>
            {canEnable ? "启用" : "停用"}{needle ? "匹配项" : "全部"}
          </Button>
          {onRefresh && <span role="status" className="text-ui-sm text-foreground-subtle">{syncing ? "正在从供应商获取模型…" : sync}</span>}
        </div>
      )}
      {editing && <ModelEditor {...props} initial={editing} onClose={() => setEditing(null)} />}
      <ConfirmDialog open={!!removing} titleId="remove-model" destructive title={`移除模型“${removing?.name}”？`}
        description="保存后，此模型将不再出现在选择器中。" confirmLabel="移除" onCancel={() => setRemoving(null)}
        onConfirm={() => { onChange(models.filter((model) => model.id !== removing?.id)); setRemoving(null); }} />
    </div>
  );
}

function ModelEditor({ initial, catalog, provider, disabled, models, onChange, onClose }: Props & { initial: ProviderModel; onClose(): void }) {
  const [id, setId] = useState(initial.id);
  const [name, setName] = useState(initial.name);
  const [context, setContext] = useState(initial.contextWindow?.toString() ?? "");
  const [output, setOutput] = useState(initial.maxOutputTokens?.toString() ?? "");
  const [levels, setLevels] = useState(initial.thoughtLevels?.length === 0 ? "-" : initial.thoughtLevels?.join(", ") ?? "");
  const [tools, setTools] = useState(initial.supportsTools);
  const [error, setError] = useState("");
  const modelId = id.trim();
  const known = models.find((model) => model.id === modelId);
  const recommendation = resolveCatalogEntry({ catalog: catalog?.entries ?? [], modelId, providerId: provider.id, providerName: provider.name });
  const auto: ProviderModel = {
    id: modelId, name, contextWindow: null, supportsTools: tools, enabled: initial.enabled,
    remote: known?.remote, catalog: catalogCapabilities(recommendation) ?? known?.catalog,
  };
  const resolved = effectiveModel(auto);
  function submit() {
    if (!modelId) return setError("请输入模型 ID");
    if (known && initial.id !== modelId) return setError(t("vela.settings.modelIdDuplicate"));
    if ([context, output].some((s) => s.trim() && (!Number.isSafeInteger(Number(s)) || Number(s) <= 0))) return setError("窗口和输出上限需要填写正整数");
    const thoughtLevels = [...new Set(levels.split(/[,，]/).map((s) => s.trim()).filter(Boolean))];
    const model: ProviderModel = {
      ...auto, name: name.trim() || recommendation?.name || modelId, contextWindow: Number(context) || null,
      ...(Number(output) ? { maxOutputTokens: Number(output) } : {}),
      ...(thoughtLevels.length ? { thoughtLevels: levels.trim() === "-" ? [] : thoughtLevels } : {}),
    };
    onChange(initial.id ? models.map((m) => m.id === initial.id ? model : m) : [...models, model]);
    onClose();
  }
  return (
    <DialogShell open labelledBy="model-editor-title" className="max-w-lg p-6" onCancel={onClose}>
      <h3 id="model-editor-title" className="mb-5 text-ui-xl font-semibold">{initial.id ? "编辑模型" : "添加模型"}</h3>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (!disabled) submit(); }}>
        <Field label="模型 ID" htmlFor="model-id">
          <input id="model-id" data-autofocus="" className={settingsInputClass} required spellCheck={false} value={id} placeholder="供应商提供的完整 ID" onChange={(e) => setId(e.target.value)} />
        </Field>
        <Field label="显示名称" htmlFor="model-name">
          <input id="model-name" className={settingsInputClass} value={name} placeholder={recommendation?.name ?? (modelId || "默认使用模型 ID")} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="上下文窗口" htmlFor="model-window">
          <input id="model-window" type="number" min={1} value={context} onChange={(e) => setContext(e.target.value)} className={settingsInputClass} placeholder="自动" />
          <p className="mt-1.5 text-ui-sm text-foreground-subtle">留空自动匹配 · {sourceLabels[contextWindowSource(auto)]} {(resolved.contextWindow ?? DEFAULT_CONTEXT_WINDOW).toLocaleString()} tokens</p>
        </Field>
        <details className="group border-y border-border py-3">
          <summary className="flex cursor-pointer list-none items-center gap-1 text-ui-caption font-medium"><ChevronRight className="size-3.5 group-open:rotate-90" />高级设置</summary>
          <div className="mt-3 flex flex-col gap-3">
            <Field label="最大输出 tokens" htmlFor="model-output"><input id="model-output" className={settingsInputClass} type="number" min={1} value={output} onChange={(e) => setOutput(e.target.value)} placeholder={`自动 · ${resolved.maxOutputTokens ?? "由供应商决定"}`} /></Field>
            <Field label="推理档位" htmlFor="model-levels"><input id="model-levels" className={settingsInputClass} value={levels} onChange={(e) => setLevels(e.target.value)} placeholder={resolved.thoughtLevels?.join(", ") || "自动"} />
              <p className="mt-1.5 text-ui-sm text-foreground-subtle">从低到高用逗号分隔。留空自动匹配，输入 - 停用。</p>
            </Field>
            <div className="flex items-center justify-between text-ui-caption">支持工具调用<Toggle label="支持工具调用" checked={tools} onChange={setTools} /></div>
          </div>
        </details>
        {error && <p role="alert" className="text-ui-sm text-destructive">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button className="mr-auto" onClick={() => { setContext(""); setOutput(""); setLevels(""); }}>恢复自动</Button>
          <Button size="md" onClick={onClose}>取消</Button><Button type="submit" size="md" variant="primary" disabled={disabled}>应用</Button>
        </div>
      </form>
    </DialogShell>
  );
}
