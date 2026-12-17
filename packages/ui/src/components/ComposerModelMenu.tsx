import { memo, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, CircleX, Search, Settings2 } from "lucide-react";
import { DEFAULT_CONTEXT_WINDOW, effectiveModel, type ModelSelection, type ProviderView } from "@vela/shared";
import { useVelaStore } from "../store/StoreProvider.js";
import { cn } from "../lib/cn.js";
import { t } from "../i18n/messages.js";
import { resolveComposerModel } from "../lib/providerSelection.js";
import { getChatToolbarShortcutKey, getNextConfigSelectValue } from "../lib/toolbarShortcuts.js";
import { MenuItem, MenuPopover, MenuSeparator } from "./ui/menu-popover.js";
import { ScrollFadeViewport } from "./ui/scroll-fade-viewport.js";
import { ComposerThoughtLevelControl } from "./ComposerThoughtLevelControl.js";
import { ComposerTriggerTransition } from "./ComposerTriggerTransition.js";
import { ProviderGlyph, formatContextWindow } from "./settings/SettingsControls.js";

export const ComposerModelMenu = memo(function ComposerModelMenu({ open, onOpenChange, onManage }: {
  open: boolean;
  onOpenChange(open: boolean): void;
  onManage(): void;
}) {
  const providers = useVelaStore((s) => s.providers);
  const loaded = useVelaStore((s) => s.providersLoaded);
  const session = useVelaStore((s) => s.sessions.find((item) => item.id === s.activeSessionId));
  const draft = useVelaStore((s) => s.draftModel);
  const preferred = useVelaStore((s) => s.preferredModel);
  const choose = useVelaStore((s) => s.chooseModel);
  const trigger = useRef<HTMLButtonElement>(null);
  const model = resolveComposerModel(providers, session, draft, preferred);
  const { selection, available, thoughtLabel } = model;
  const provider = providers.find((item) => item.id === selection?.providerId);
  const current = provider?.models.find((item) => item.id === selection?.modelId);
  const unavailable = loaded && selection && !available;
  const label = (current?.name ?? selection?.modelId ?? t("chat.toolbar.model.label")) + (unavailable ? "（不可用）" : "");
  const title = [provider?.name, label, thoughtLabel && `推理强度 · ${thoughtLabel}`].filter(Boolean).join(" · ");
  return (
    <div className="relative flex min-w-0 items-center">
      <button ref={trigger} type="button" aria-haspopup="menu" aria-expanded={open}
        title={title} aria-label={selection ? `选择模型 · ${title}` : label}
        onMouseDown={(event) => event.preventDefault()} onClick={() => onOpenChange(!open)}
        className={cn("flex h-7 min-w-0 max-w-72 items-center gap-1 rounded-lg pl-2 pr-1.5 text-ui-caption transition-colors hover:bg-hover hover:text-foreground aria-expanded:bg-selected aria-expanded:text-foreground",
          unavailable ? "text-destructive" : "text-foreground-subtle")}>
        <ComposerTriggerTransition open={open} label={label} thoughtLabel={thoughtLabel} />
      </button>
      <MenuPopover open={open} onClose={() => onOpenChange(false)} anchorRef={trigger} align="end" className="w-[clamp(19rem,23em,25rem)] rounded-xl p-1.5">
        {open && <ModelOptions providers={providers} model={model} onSelect={(next, close) => {
          void choose(next);
          if (close) onOpenChange(false);
        }} onManage={() => { onOpenChange(false); onManage(); }} onClose={() => onOpenChange(false)} />}
      </MenuPopover>
    </div>
  );
});

/** 浏览供应商只切换列表。选择模型或更改推理档位才提交。 */
function ModelOptions({ providers, model, onSelect, onManage, onClose }: {
  providers: ProviderView[];
  model: ReturnType<typeof resolveComposerModel>;
  onSelect(model: ModelSelection, close: boolean): void;
  onManage(): void;
  onClose(): void;
}) {
  const [browse, setBrowse] = useState(false);
  const [selectedGroup, setSelectedGroup] = useState<string>();
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const { selection, available, thought, thoughtLabel } = model;
  const groups = providers.filter((item) => item.enabled);
  const group = groups.find((p) => p.id === (selectedGroup ?? selection?.providerId))
    ?? groups.find((p) => p.hasApiKey && p.models.some((m) => m.enabled)) ?? groups[0];
  const activeGroup = available && selection?.providerId === group?.id;
  const enabled = group?.models.filter((m) => m.enabled) ?? [];
  const needle = query.trim().toLowerCase();
  const models = needle ? enabled.filter((m) => m.name.toLowerCase().includes(needle) || m.id.toLowerCase().includes(needle)) : enabled;

  function changePage(next: boolean) {
    setBrowse(next);
    setQuery("");
    requestAnimationFrame(() => {
      const target = search.current ?? list.current?.querySelector<HTMLElement>('[aria-checked="true"]')
        ?? list.current?.querySelector<HTMLElement>("button:not(:disabled)");
      target?.focus();
    });
  }
  function changeThought(value: string) {
    if (activeGroup && selection) onSelect({ ...selection, options: { ...selection.options, reasoningLevel: value } }, false);
  }
  const providerLabel = group && <><ProviderGlyph name={group.name} className="size-5 text-ui-sm" />
    <span className="min-w-0 flex-1 truncate text-left font-medium">{group.name}</span></>;
  const providerClass = "flex min-h-8 shrink-0 items-center gap-2 rounded-lg px-2 text-ui-caption";
  return (
    <div className="flex min-h-0 flex-col" onKeyDown={(e) => {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      if (browse && (e.key === "Escape" || e.key === "ArrowLeft")) {
        e.preventDefault(); e.stopPropagation(); changePage(false); return;
      }
      const shortcut = getChatToolbarShortcutKey(e);
      if (shortcut === "model") { e.preventDefault(); e.stopPropagation(); onClose(); }
      if (shortcut === "thought" && !browse && activeGroup && thought && thought.options.length > 1) {
        e.preventDefault(); e.stopPropagation();
        const next = getNextConfigSelectValue(thought.options.map((entry) => entry.value), thought.currentValue);
        if (next) changeThought(next);
      }
    }}>
      {browse ? <>
        <MenuItem icon={<ChevronLeft />} onSelect={() => changePage(false)}>供应商</MenuItem>
        <MenuSeparator />
        <ScrollFadeViewport ref={list} className="max-h-72">
          {groups.map((p) => <MenuItem key={p.id} icon={<ProviderGlyph name={p.name} />} selected={p.id === group?.id}
            shortcut={p.hasApiKey ? `${p.models.filter((m) => m.enabled).length} 个模型` : "未配置"}
            onSelect={() => { setSelectedGroup(p.id); changePage(false); }}>{p.name}</MenuItem>)}
        </ScrollFadeViewport>
      </> : <>
        {group && (groups.length > 1 ? (
          <button type="button" role="menuitem" aria-haspopup="menu" onClick={() => changePage(true)}
            onKeyDown={(e) => { if (e.key === "ArrowRight") { e.preventDefault(); changePage(true); } }}
            className={cn(providerClass, "hover:bg-menu-hover focus-visible:bg-menu-hover")}>
            {providerLabel}<span className="text-ui-sm text-foreground-subtle">切换供应商</span><ChevronRight className="size-3.5 text-foreground-subtle" />
          </button>
        ) : <div className={providerClass}>{providerLabel}</div>)}
        {group && <MenuSeparator />}
        {(enabled.length > 5 || query) && <div className="relative mb-1 shrink-0">
          <Search aria-hidden className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-foreground-subtle" />
          <input ref={search} type="text" role="searchbox" data-autofocus="" aria-label="搜索模型" placeholder="搜索模型" value={query}
            onMouseDown={(e) => e.stopPropagation()} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || (e.key !== "Enter" && e.key !== "ArrowDown")) return;
              e.preventDefault();
              const first = list.current?.querySelector<HTMLButtonElement>("button:not(:disabled)");
              if (e.key === "Enter") { if (!e.repeat) first?.click(); } else first?.focus();
            }} className="h-8 w-full rounded-lg border border-transparent bg-surface px-7 text-ui-caption outline-none focus:border-border-hover" />
          {query && <button type="button" aria-label="清空搜索" onClick={() => { setQuery(""); search.current?.focus(); }} className="absolute right-2 top-1/2 -translate-y-1/2 text-foreground-subtle"><CircleX className="size-3.5" /></button>}
        </div>}
        <ScrollFadeViewport ref={list} className="max-h-60 min-h-9">
          {group && models.length ? models.map((item) => {
            const active = activeGroup && selection?.modelId === item.id;
            const limit = effectiveModel(item).contextWindow;
            return (
              <button key={item.id} role="menuitemradio" aria-checked={active} type="button" disabled={!group.hasApiKey}
                title={`${item.id} · ${limit ? "上下文" : "估算"} ${(limit ?? DEFAULT_CONTEXT_WINDOW).toLocaleString()}`}
                className={cn("flex min-h-9 w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-ui-base hover:bg-menu-hover focus-visible:bg-menu-hover disabled:opacity-50", active && "bg-selected text-selected-foreground")}
                onClick={() => active ? onClose() : onSelect({ providerId: group.id, modelId: item.id }, true)}>
                <span className="min-w-0 flex-1 truncate">{item.name}</span>
                <span className="shrink-0 text-ui-sm tabular-nums text-foreground-subtle">{!limit && "≈"}{formatContextWindow(limit ?? DEFAULT_CONTEXT_WINDOW)}</span>
                <span className="size-4 shrink-0">{active && <Check className="size-4" />}</span>
              </button>
            );
          }) : <p role="status" className="px-2 py-3 text-ui-caption text-foreground-subtle">{needle ? "无匹配模型" : "暂无已启用模型"}</p>}
          {group && !group.hasApiKey && <p className="px-2 py-1 text-ui-caption text-foreground-subtle">请先配置供应商连接</p>}
        </ScrollFadeViewport>
        {activeGroup && thought && thoughtLabel && <>
          <MenuSeparator />
          <ComposerThoughtLevelControl option={thought} label={thoughtLabel} onChange={changeThought} />
        </>}
      </>}
      <MenuSeparator />
      <MenuItem icon={<Settings2 />} onSelect={onManage}>管理模型</MenuItem>
    </div>
  );
}
