import { Fragment, useRef, useState } from "react";
import { Check, ChevronDown, Search, X } from "lucide-react";
import { useVelaStore } from "../store/StoreProvider.js";
import { cn } from "../lib/cn.js";
import { t } from "../i18n/messages.js";
import { isModelAvailable, pickDefaultModel } from "../lib/providerSelection.js";
import { resolveModelThoughtOption } from "../lib/modelThoughtOption.js";
import { MenuPopover } from "./ui/menu-popover.js";
import { ComposerTriggerTransition } from "./ComposerTriggerTransition.js";

/**
 * composer 右下角的模型切换菜单。
 *
 * 结构照 ZCode `ComposerModelMenu` + `ModelConfigSelect` 的合并入口：
 * - 触发器是 ghost 按钮（高 28px）：当前模型名 + chevron，无模型时显示占位文案；
 * - 菜单向上展开，w-72：先按 Provider 分组标题，再列模型单选，选中项右侧打勾；
 * - 未配置密钥 / 已停用的 Provider 模型不可选（ZCode 同样把无连接的模型置灰）。
 *
 * 与 ZCode 的差异：ZCode 的菜单还有 Provider 二级页、思考强度滑杆与"管理模型"页脚；
 * Vela 的 Provider 只有一级、没有思考强度档位，因此保留分组 + 单选这一层。
 */
export function ComposerModelMenu({
  open: controlledOpen,
  onOpenChange,
}: {
  /** 受控开合（工具栏快捷键 Ctrl/Cmd+M 用）；不传则组件自管。 */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
} = {}) {
  const providers = useVelaStore((state) => state.providers);
  const providersLoaded = useVelaStore((state) => state.providersLoaded);
  const session = useVelaStore(
    (state) => state.sessions.find((entry) => entry.id === state.activeSessionId) ?? null,
  );
  const setSessionModel = useVelaStore((state) => state.patchActiveSession);
  const draftModel = useVelaStore((state) => state.draftModel);
  const preferredModel = useVelaStore((state) => state.preferredModel);
  const setDraftModel = useVelaStore((state) => state.setDraftModel);

  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = (next: boolean): void => {
    // 关闭即清空搜索：受控开合（Ctrl+M）不经过触发器，清空必须在这里做，
    // 否则快捷键打开时会停在上次筛选结果（ZCode 关闭/切换菜单即清空）。
    if (!next) setSearch("");
    if (controlledOpen === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  };
  // 照 ZCode ComposerModelMenu 的搜索框：只按展示名做大小写不敏感子串过滤，
  // 关闭/切换菜单即清空，避免下次打开停在上次筛选结果。
  const [search, setSearch] = useState("");
  const triggerRef = useRef<HTMLButtonElement>(null);

  // 草稿页没有会话，但首次发送实际会用默认 Provider；这里必须显示同一个模型，
  // 否则用户看到「选择模型」而发送后落到另一个模型。
  const selection = session ? session.model : pickDefaultModel(providers, draftModel, null, preferredModel);
  const currentProvider = providers.find((entry) => entry.id === selection?.providerId) ?? null;
  const currentModel =
    currentProvider?.models.find((entry) => entry.id === selection?.modelId) ?? null;
  const modelLabel = selection && session && providersLoaded && !isModelAvailable(providers, selection)
    ? (currentModel?.name ?? selection.modelId) + "（不可用）"
    : currentModel?.name ?? null;

  // 已停用的 Provider / 单个停用的模型都不参与选择；
  // 当前选中的 Provider 即使停用也要能回显，避免触发器的名字突然消失。
  const needle = search.trim().toLocaleLowerCase();
  const selectableProviders = providers
    .filter((provider) => provider.enabled)
    .map((provider) => ({
      provider,
      models: provider.models.filter(
        (model) =>
          model.enabled &&
          (needle.length === 0 ||
            model.name.toLocaleLowerCase().includes(needle)),
      ),
    }))
    .filter(
      ({ provider, models }) =>
        models.length > 0 ||
        (needle.length === 0 && provider.id === currentProvider?.id),
    );
  const disabled = selectableProviders.length === 0;

  return (
    <div className="relative flex min-w-0 items-center">
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("chat.toolbar.model.label")}
        title={modelLabel ?? t("chat.toolbar.model.label")}
        onClick={() => {
          if (!open) setSearch("");
          setOpen(!open);
        }}
        className={cn(
          "flex h-7 min-w-0 max-w-56 items-center gap-1 rounded-lg pl-2 pr-1.5 text-ui-base transition-colors hover:bg-[var(--color-surface-hover)] disabled:pointer-events-none disabled:opacity-50",
          modelLabel
            ? "text-[var(--color-foreground-subtle)] hover:text-[var(--color-foreground)]"
            : "text-[var(--color-foreground-subtlest)] hover:text-[var(--color-foreground-subtle)]",
        )}
      >
        {/* 打开时触发文案切回「选择模型」（照 ZCode showSelectionLabel），
            开合之间走 ComposerTriggerTransition 的新旧帧交叉过渡。 */}
        <ComposerTriggerTransition open={open && Boolean(selection)}>
          <span className="min-w-0 truncate">
            {open && selection
              ? t("chat.toolbar.model.label")
              : (modelLabel ?? t("chat.toolbar.model.label"))}
          </span>
          <ChevronDown className="size-3.5 shrink-0" strokeWidth={1.8} />
        </ComposerTriggerTransition>
      </button>

      <MenuPopover
        open={open}
        onClose={() => {
          setOpen(false);
          setSearch("");
        }}
        anchorRef={triggerRef}
        align="end"
        className="w-72"
      >
        <div className="px-2 py-1 text-ui-sm text-[var(--color-foreground-subtle)]">
          {t("chat.toolbar.combined.models")}
        </div>
        <div className="relative mx-2 mb-1">
          <Search
            className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-[var(--color-foreground-subtlest)]"
            strokeWidth={1.8}
            aria-hidden="true"
          />
          <input
            aria-label={t("chat.toolbar.model.search")}
            placeholder={t("chat.toolbar.model.search")}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            className="h-7 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-background)] pl-7 pr-7 text-ui-base text-[var(--color-foreground)] outline-none placeholder:text-[var(--color-foreground-subtlest)] focus:border-[var(--color-border-hover)]"
          />
          {search.length > 0 ? (
            <button
              type="button"
              aria-label={t("common.clear")}
              title={t("common.clear")}
              onClick={() => setSearch("")}
              className="absolute right-1 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded text-[var(--color-foreground-subtlest)] hover:text-[var(--color-foreground)]"
            >
              <X className="size-3" strokeWidth={1.8} />
            </button>
          ) : null}
        </div>

        {selectableProviders.length === 0 ? (
          <div className="px-2 py-2 text-ui-base text-[var(--color-foreground-subtlest)]">
            {/* 搜索无命中与确实没有可用模型是两种状态（ZCode
                `chat.toolbar.model.empty` 与连接态文案分开）。 */}
            {needle.length > 0
              ? t("chat.toolbar.model.empty")
              : t("vela.composer.noModels")}
          </div>
        ) : (
          selectableProviders.map(({ provider, models }, providerIndex) => {
            const canUse = provider.hasApiKey;
            return (
              <Fragment key={provider.id}>
                {providerIndex > 0 ? (
                  <div className="my-1 h-px shrink-0 bg-[var(--color-border)]/50" />
                ) : null}
                <div className="flex min-w-0 items-center gap-2 px-2 pb-1 pt-1.5 text-ui-sm text-[var(--color-foreground-subtle)]">
                  <span className="min-w-0 truncate">{provider.name}</span>
                  {!canUse ? (
                    <span className="ml-auto shrink-0 text-[var(--color-foreground-subtlest)]">
                      {t("vela.composer.noApiKey")}
                    </span>
                  ) : null}
                </div>
                {models.map((model) => {
                  const active =
                    selection?.providerId === provider.id && selection.modelId === model.id;
                  return (
                    <button
                      key={model.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={active}
                      disabled={!canUse}
                      onClick={() => {
                        setOpen(false);
                        if (active) return;
                        // 照 ZCode `completeNewModelSelection`：用户主动选模型时取
                        // 新模型声明的最后一档（最高档）作默认，不沿用旧模型的档位；
                        // 新模型不支持档位时只保留身份（normalizeModelSelection 同语义）。
                        const option = resolveModelThoughtOption({
                          providers,
                          providerId: provider.id,
                          modelId: model.id,
                        });
                        const next = {
                          providerId: provider.id,
                          modelId: model.id,
                          ...(option?.options.length
                            ? {
                                options: {
                                  reasoningLevel: option.options.at(-1)?.value,
                                },
                              }
                            : {}),
                        };
                        // 已有会话即时落库；草稿页先记住，首发建会话时带上。
                        if (session) void setSessionModel({ model: next });
                        else setDraftModel(next);
                      }}
                      className={cn(
                        "relative flex min-h-7 w-full items-center rounded-md py-1.5 pl-2 pr-8 text-left text-ui-base text-[var(--color-foreground)] transition-colors",
                        "hover:bg-[var(--color-surface-hover)]",
                        "disabled:pointer-events-none disabled:text-[var(--color-foreground-subtlest)]",
                      )}
                    >
                      <span className="min-w-0 truncate">{model.name}</span>
                      {active ? (
                        <Check
                          className="absolute right-2 top-1/2 size-4 -translate-y-1/2 text-[var(--color-foreground-subtle)]"
                          strokeWidth={2}
                        />
                      ) : null}
                    </button>
                  );
                })}
              </Fragment>
            );
          })
        )}
      </MenuPopover>
    </div>
  );
}
