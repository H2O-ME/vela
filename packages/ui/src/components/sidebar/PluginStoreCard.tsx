/**
 * 插件商店卡片与行内动作（移植 ZCode PluginStoreCard：整行可点进详情、
 * 40px 头像 + 标题/徽标 + 单行描述；已安装显示开关/菜单/更新，
 * 未安装显示安装胶囊）。Vela 用 Toggle 代 Radix Switch、
 * MenuPopover 代 DropdownMenu。
 */
import { useRef, useState } from "react";
import {
  Blocks,
  Crown,
  Download,
  LoaderCircle,
  MoreHorizontal,
  Power,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { cn } from "../../lib/cn.js";
import { t } from "../../i18n/messages.js";
import { Button } from "../ui/button.js";
import { MenuItem, MenuPopover, MenuSeparator } from "../ui/menu-popover.js";
import { Toggle } from "../settings/SettingsControls.js";
import {
  canUpdateItem,
  type PluginStoreActions,
  type StorePluginItem,
} from "./PluginStorePage.js";

/** 商店条目头像：listing.icon（仅 https）优先，失败/缺失降级为 bg-surface 方块 + Blocks 图标。 */
export function PluginStoreAvatar({
  item,
  className,
  iconClassName,
}: {
  item: Pick<StorePluginItem, "name" | "listing">;
  className?: string;
  iconClassName?: string;
}) {
  const [failed, setFailed] = useState(false);
  const icon = item.listing?.icon;
  const showImage = Boolean(icon && icon.startsWith("https://") && !failed);
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden rounded-xl bg-surface text-foreground-subtle",
        className ?? "size-10",
      )}
    >
      {showImage ? (
        <img
          src={icon}
          alt=""
          draggable={false}
          onError={() => setFailed(true)}
          className={cn("size-full object-cover", iconClassName)}
        />
      ) : (
        <Blocks className={cn("size-5", iconClassName)} strokeWidth={1.8} />
      )}
    </span>
  );
}

/**
 * 付费套餐提示（照 ZCode PluginStorePaidPlanBadge）：目录条目声明
 * `requiresPaidPlan` 时在标题右侧展示徽标，表达「需要付费套餐才好用」的
 * 使用条件，不做安装门禁。Vela 无 Tooltip 组件，沿用 title 即时提示。
 * 用户反馈不喜欢这个徽标，渲染已关；数据字段保留待后续启用时直接恢复。
 */
export function PluginStorePaidPlanBadge(_props: { item: StorePluginItem }) {
  void _props;
  return null;
}

export function PluginStoreUpdateBadge({ item }: { item: StorePluginItem }) {
  if (!canUpdateItem(item)) return null;
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1 rounded-full bg-success-surface px-1.5 py-0.5 text-ui-sm leading-none whitespace-nowrap text-success"
      aria-label={t("plugins.updateAvailable")}
    >
      <Download className="size-3" aria-hidden="true" />
      {t("plugins.updateAvailable")}
    </span>
  );
}

export function PluginStoreOrphanedHint({
  item,
  large = false,
}: {
  item: StorePluginItem;
  large?: boolean;
}) {
  if (!item.orphaned) return null;
  return (
    <div
      className={cn(
        "flex items-center gap-1 text-warning",
        large ? "text-ui-base" : "mt-0.5 text-ui-sm",
      )}
    >
      <TriangleAlert className={cn("shrink-0", large ? "size-3.5" : "size-3")} aria-hidden="true" />
      <span className="truncate">{t("plugins.sourceMissing")}</span>
    </div>
  );
}

/** 已安装条目的「…」菜单：启用/禁用 + 卸载（卡片 hover 显形，详情页常驻）。 */
export function PluginStoreItemMenu({
  item,
  actions,
  showEnabledAction = true,
}: {
  item: StorePluginItem;
  actions: PluginStoreActions;
  showEnabledAction?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const enabled = item.info?.enabled ?? false;
  const busy = actions.isBusy(item.id);
  const canToggle = showEnabledAction && item.info !== undefined;
  const hasActionsBeforeUninstall = canToggle;
  return (
    <>
      <span ref={anchorRef} className="inline-flex">
      <Button
        type="button"
        variant="ghost"
        size="icon-md"
        data-testid="plugin-store-item-menu"
        data-plugin-id={item.id}
        aria-label={t("plugins.menuLabel")}
        aria-expanded={open}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((value) => !value);
        }}
        className="text-foreground-subtle"
      >
        {busy ? (
          <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
        ) : (
          <MoreHorizontal className="size-4" aria-hidden="true" />
        )}
      </Button>
      </span>
      <MenuPopover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={anchorRef}
        align="end"
        side="bottom"
      >
        {canToggle ? (
          <MenuItem
            disabled={busy}
            icon={<Power className="size-4" aria-hidden="true" />}
            onSelect={() => {
              setOpen(false);
              actions.onSetEnabled(item, !enabled);
            }}
          >
            {enabled ? t("plugins.menuDisable") : t("plugins.menuEnable")}
          </MenuItem>
        ) : null}
        {item.installed ? (
          <>
            {hasActionsBeforeUninstall ? <MenuSeparator /> : null}
            <MenuItem
              destructive
              disabled={busy}
              icon={<Trash2 className="size-4" aria-hidden="true" />}
              onSelect={() => {
                setOpen(false);
                actions.onUninstall(item);
              }}
            >
              {t("plugins.uninstall")}
            </MenuItem>
          </>
        ) : null}
      </MenuPopover>
    </>
  );
}

export function PluginStoreInstallButton({
  item,
  actions,
  size = "md",
}: {
  item: StorePluginItem;
  actions: PluginStoreActions;
  size?: "sm" | "md";
}) {
  const installing = actions.isBusy(item.id) && !item.installed;
  return (
    <Button
      type="button"
      variant="secondary"
      size={size}
      className="rounded-full"
      disabled={installing}
      data-testid="plugin-store-install"
      data-plugin-id={item.id}
      onClick={(event) => {
        event.stopPropagation();
        actions.onInstall(item);
      }}
    >
      {installing ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" /> : null}
      {installing ? t("plugins.installing") : t("plugins.install")}
    </Button>
  );
}

export function PluginStoreUpdateButton({
  item,
  actions,
  size = "md",
}: {
  item: StorePluginItem;
  actions: PluginStoreActions;
  size?: "sm" | "md";
}) {
  if (!canUpdateItem(item)) return null;
  const busy = actions.isBusy(item.id);
  return (
    <Button
      type="button"
      variant="secondary"
      size={size}
      className="rounded-full"
      disabled={busy}
      data-testid="plugin-store-card-update"
      data-plugin-id={item.id}
      onClick={(event) => {
        event.stopPropagation();
        actions.onUpdate(item);
      }}
    >
      {busy ? (
        <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
      ) : (
        <Download className="size-3.5" aria-hidden="true" />
      )}
      {t("plugins.update")}
    </Button>
  );
}

/** 商店卡片：整行可点进详情；已安装显示开关+菜单+更新，未安装显示安装胶囊。 */
export function PluginStoreCard({
  item,
  actions,
  management = false,
}: {
  item: StorePluginItem;
  actions: PluginStoreActions;
  management?: boolean;
}) {
  const displayName = item.displayName;
  const description = item.description ?? t("plugins.noDescription");
  const open = () => actions.onOpenDetail(item.id);
  return (
    <div
      role="button"
      tabIndex={0}
      data-testid="plugin-store-card"
      data-plugin-id={item.id}
      className="group/card flex min-w-0 cursor-pointer items-center gap-3 rounded-xl px-2 py-3 transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
      onClick={open}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          open();
        }
      }}
    >
      <PluginStoreAvatar item={item} className="size-10" />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 truncate text-ui-base font-medium leading-5 text-foreground">
            {displayName}
          </span>
          <PluginStorePaidPlanBadge item={item} />
          <PluginStoreUpdateBadge item={item} />
        </div>
        <PluginStoreOrphanedHint item={item} />
        <div className="mt-0.5 min-h-5 truncate text-ui-caption leading-5 text-foreground-subtle">
          {description}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {item.installed ? (
          <>
            <PluginStoreUpdateButton item={item} actions={actions} size="md" />
            {item.info?.packagePresent !== false ? (
              <span className="opacity-0 focus-within:opacity-100 group-hover/card:opacity-100 [@media(hover:none)]:opacity-100">
                <PluginStoreItemMenu item={item} actions={actions} showEnabledAction={false} />
              </span>
            ) : null}
            {item.info ? (
              <span
                onClick={(event) => event.stopPropagation()}
                aria-busy={actions.isToggling(item.id)}
              >
                <Toggle
                  checked={item.info.enabled}
                  disabled={actions.isBusy(item.id)}
                  label={t(item.info.enabled ? "plugins.toggleDisable" : "plugins.toggleEnable", {
                    name: displayName,
                  })}
                  onChange={(enabled) => actions.onSetEnabled(item, enabled)}
                />
              </span>
            ) : null}
            <span
              className="sr-only"
              data-testid={management ? "plugin-settings-enabled-switch" : "plugin-store-enabled-switch"}
            />
          </>
        ) : (
          <PluginStoreInstallButton item={item} actions={actions} size="md" />
        )}
      </div>
    </div>
  );
}
