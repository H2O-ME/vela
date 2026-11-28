import { Fragment, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { useVelaStore } from "../store/StoreProvider.js";
import { cn } from "../lib/cn.js";
import { t } from "../i18n/messages.js";
import { pickDefaultModel } from "../lib/providerSelection.js";
import { MenuPopover } from "./ui/menu-popover.js";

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
export function ComposerModelMenu() {
  const providers = useVelaStore((state) => state.providers);
  const session = useVelaStore(
    (state) => state.sessions.find((entry) => entry.id === state.activeSessionId) ?? null,
  );
  const setSessionModel = useVelaStore((state) => state.patchActiveSession);
  const draftModel = useVelaStore((state) => state.draftModel);
  const setDraftModel = useVelaStore((state) => state.setDraftModel);

  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  // 草稿页没有会话，但首次发送实际会用默认 Provider；这里必须显示同一个模型，
  // 否则用户看到「选择模型」而发送后落到另一个模型。
  const selection = session?.model ?? draftModel ?? pickDefaultModel(providers);
  const currentProvider = providers.find((entry) => entry.id === selection?.providerId) ?? null;
  const currentModel =
    currentProvider?.models.find((entry) => entry.id === selection?.modelId) ?? null;
  const modelLabel = currentModel?.name ?? null;

  // 已停用的 Provider / 单个停用的模型都不参与选择；
  // 当前选中的 Provider 即使停用也要能回显，避免触发器的名字突然消失。
  const selectableProviders = providers
    .filter((provider) => provider.enabled)
    .map((provider) => ({
      provider,
      models: provider.models.filter((model) => model.enabled),
    }))
    .filter(
      ({ provider, models }) => models.length > 0 || provider.id === currentProvider?.id,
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
        onClick={() => setOpen((value) => !value)}
        className={cn(
          "flex h-7 min-w-0 max-w-56 items-center gap-1 rounded-lg pl-2 pr-1.5 text-ui-base transition-colors hover:bg-[var(--color-surface-hover)] disabled:pointer-events-none disabled:opacity-50",
          modelLabel
            ? "text-[var(--color-foreground-subtle)] hover:text-[var(--color-foreground)]"
            : "text-[var(--color-foreground-subtlest)] hover:text-[var(--color-foreground-subtle)]",
        )}
      >
        <span className="min-w-0 truncate">{modelLabel ?? t("chat.toolbar.model.label")}</span>
        <ChevronDown className="size-3.5 shrink-0" strokeWidth={1.8} />
      </button>

      <MenuPopover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={triggerRef}
        align="end"
        className="w-72"
      >
        <div className="px-2 py-1 text-ui-sm text-[var(--color-foreground-subtle)]">
          {t("chat.toolbar.combined.models")}
        </div>

        {selectableProviders.length === 0 ? (
          <div className="px-2 py-2 text-ui-base text-[var(--color-foreground-subtlest)]">
            {t("vela.composer.noModels")}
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
                        const next = { providerId: provider.id, modelId: model.id };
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