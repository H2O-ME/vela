import { useRef, useState } from "react";
import { FileDiff, FolderOpen, Plus, SquareTerminal, X } from "lucide-react";
import { WorkflowAgentFace } from "../workflow/WorkflowAgentFace.js";
import { SUBAGENT_WORKFLOW_COLOR } from "../settings/subagentsSettingsShared.js";
import { useToolPresentationCapabilities } from "../workflow/toolPresentationCapabilities.js";
import { cn } from "../../lib/cn.js";
import type { SidePaneTab } from "../../lib/sidePaneTabs.js";
import { sessionTabTitle } from "../../lib/sidePaneTabs.js";
import { ContextMenu, type ContextMenuPoint } from "../ui/context-menu.js";
import { MenuItem } from "../ui/menu-popover.js";
import { t } from "../../i18n/messages.js";

/**
 * 侧边面板 tab 条。
 *
 * 结构照 ZCode `AnimatedSidePanePanel` 的 `TabsList`（:1022-1116）与
 * `SortableSidePaneTabTrigger`（SidePaneTabTrigger.tsx:106-209）：
 *
 *   h-12 拖动区
 *   ├ 左侧 ↧ 概览钮（Vela 未做标签概览，省略）
 *   ├ 横向滚动 tab 区（tab 从 156px 等宽收缩到 60px，最小宽度之和仍溢出才滚动）
 *   │   └ tab：16px 图标 + 标题（mask 渐隐）+ 关闭钮
 *   ├ 「+」新增（溢出时移到右侧固定区）
 *   └ 面板开关 + 窗控
 *
 * 与 ZCode 的差异：Vela 没有 dnd-kit，横向拖拽排序未实现（ZCode 用
 * `@dnd-kit/sortable` 的 `horizontalListSortingStrategy`）；右键菜单保留
 * 「关闭 / 关闭其他 / 关闭全部」三项。
 */

/** ZCode `SIDE_PANE_TAB_MIN_WIDTH_PX` / 默认等宽。 */
const TAB_MIN_WIDTH_PX = 60;
const TAB_FLEX_BASIS = "flex-[1_1_9.75rem]";

export function SidePaneTabStrip({
  tabs,
  activeTabId,
  onActivate,
  onClose,
  onCloseOthers,
  onCloseAll,
  onAdd,
  trailing,
}: {
  tabs: readonly SidePaneTab[];
  activeTabId: string;
  onActivate(tabId: string): void;
  onClose(tabId: string): void;
  onCloseOthers(tabId: string): void;
  onCloseAll(): void;
  onAdd(): void;
  trailing?: React.ReactNode;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [contextTarget, setContextTarget] = useState<{
    tabId: string;
    point: ContextMenuPoint;
  } | null>(null);
  const [contextOpen, setContextOpen] = useState(false);

  return (
    <div
      role="tablist"
      aria-label={t("vela.sidePanel")}
      className="flex h-12 shrink-0 items-center border-b border-[var(--color-border)]/50 app-drag"
    >
      {/* 横向滚动区：两端渐隐由 mask 承担，只在真的溢出时出现。 */}
      <div
        ref={scrollRef}
        className={cn(
          "flex h-full min-w-0 flex-1 items-center overflow-x-auto scrollbar-hide",
          // ZCode 用 Tailwind 任意值写 mask；这里同样只在两侧做 16px 渐隐。
          "[mask-image:linear-gradient(to_right,transparent_0,black_16px,black_calc(100%-16px),transparent_100%)]",
          "[-webkit-mask-image:linear-gradient(to_right,transparent_0,black_16px,black_calc(100%-16px),transparent_100%)]",
        )}
      >
        <div className="flex h-full w-full items-center gap-1 px-2 py-2.5">
          {tabs.map((tab) => (
            <SidePaneTabButton
              key={tab.id}
              tab={tab}
              active={tab.id === activeTabId}
              canCloseOthers={tabs.length > 1}
              onActivate={() => onActivate(tab.id)}
              onClose={() => onClose(tab.id)}
              onContextMenu={(point) => {
                setContextTarget({ tabId: tab.id, point });
                setContextOpen(true);
              }}
            />
          ))}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1 px-2 app-no-drag">
        <button
          type="button"
          aria-label={t("sidePane.addTab")}
          title={t("sidePane.addTab")}
          onClick={onAdd}
          className="inline-flex size-7 items-center justify-center rounded-lg text-[var(--color-foreground-subtle)] transition-colors hover:bg-[var(--color-hover)] hover:text-[var(--color-foreground)]"
        >
          <Plus className="size-4" strokeWidth={1.8} />
        </button>
        {trailing}
      </div>

      <ContextMenu
        open={contextOpen}
        point={contextTarget?.point ?? null}
        onClose={() => setContextOpen(false)}
      >
        <MenuItem
          icon={<X />}
          onSelect={() => {
            if (contextTarget) onClose(contextTarget.tabId);
            setContextOpen(false);
          }}
        >
          {t("sidePane.closeCurrentTab")}
        </MenuItem>
        <MenuItem
          icon={<X />}
          disabled={tabs.length <= 1}
          onSelect={() => {
            if (contextTarget) onCloseOthers(contextTarget.tabId);
            setContextOpen(false);
          }}
        >
          {t("sidePane.closeOtherTabs")}
        </MenuItem>
        <MenuItem
          icon={<X />}
          onSelect={() => {
            onCloseAll();
            setContextOpen(false);
          }}
        >
          {t("sidePane.closeAllTabs")}
        </MenuItem>
      </ContextMenu>
    </div>
  );
}

function SidePaneTabButton({
  tab,
  active,
  canCloseOthers,
  onActivate,
  onClose,
  onContextMenu,
}: {
  tab: SidePaneTab;
  active: boolean;
  canCloseOthers: boolean;
  onActivate(): void;
  onClose(): void;
  onContextMenu(point: ContextMenuPoint): void;
}) {
  return (
    <div
      role="tab"
      tabIndex={0}
      aria-selected={active}
      data-side-pane-tab-id={tab.id}
      onClick={onActivate}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onActivate();
        }
      }}
      onAuxClick={(event) => {
        // ZCode：中键关闭，且不先激活目标 tab（否则会闪一下再关）。
        if (event.button !== 1) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        onContextMenu({ x: event.clientX, y: event.clientY });
      }}
      className={cn(
        "group/tab relative inline-flex h-7 min-w-15 cursor-default items-center gap-1 overflow-hidden rounded-lg border border-transparent pl-1.5 pr-2 text-ui-base font-medium whitespace-nowrap transition-all app-no-drag",
        TAB_FLEX_BASIS,
        active
          ? "bg-[var(--color-selected)] text-[var(--color-foreground)] shadow-[0_1px_2px_-1px_rgb(0_0_0/0.08)]"
          : "text-[var(--color-foreground-subtle)] hover:bg-[var(--color-hover)] hover:text-[var(--color-foreground)]",
      )}
    >
      {/* 标题用 mask 渐隐而不是省略号：ZCode `SidePaneTabItemContent` 同样处理，
          渐隐宽度留出关闭钮的位置。 */}
      <span
        className={cn(
          "flex min-w-0 flex-1 items-center gap-1 overflow-hidden whitespace-nowrap",
          "[mask-image:linear-gradient(to_right,black_calc(100%-1.25rem-0.5rem),transparent_calc(100%-1.25rem))]",
          active
            ? "[--unused:0]"
            : "group-hover/tab:[mask-image:linear-gradient(to_right,black_calc(100%-1.25rem-0.5rem),transparent_calc(100%-1.25rem))]",
        )}
      >
        <span className="flex size-4 shrink-0 items-center justify-center">
          <SidePaneTabIcon tab={tab} />
        </span>
        <span className="min-w-0 shrink truncate text-ui-base">
          {tab.kind === "session"
            ? // 照 ZCode `getSidePaneTabTitle` 的 subagent-session 分支：
              // 空标题回退通用文案，不留空白 tab。
              sessionTabTitle(tab.title, t("sidePane.subagent"))
            : tab.title}
        </span>
      </span>
      <button
        type="button"
        aria-label={t("sidePane.closeTab", { title: tab.title })}
        title={t("sidePane.closeTab", { title: tab.title })}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }}
        className={cn(
          "absolute right-1 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded-md text-[var(--color-foreground-subtle)] transition-opacity hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)]",
          // ZCode：激活 tab 常显关闭钮，非激活只在 hover / focus 时出现。
          !active &&
            "pointer-events-none opacity-0 group-hover/tab:pointer-events-auto group-hover/tab:opacity-100 group-focus-within/tab:pointer-events-auto group-focus-within/tab:opacity-100",
        )}
      >
        <X className="size-3" strokeWidth={2} />
      </button>
    </div>
  );
}

function SidePaneTabIcon({ tab }: { tab: SidePaneTab }) {
  // 照 ZCode `SubagentTabAvatar`：子会话 tab 用瓦片脸头像，按 subagentType 取配置色。
  // hook 在组件顶层无条件调用，符合 React 规则。
  const capabilities = useToolPresentationCapabilities();
  if (tab.kind === "session") {
    const configured = capabilities.agentColor?.(tab.subagentType);
    return (
      <WorkflowAgentFace
        avatarIndex={undefined}
        name={tab.subagentType}
        color={configured ? SUBAGENT_WORKFLOW_COLOR[configured] : undefined}
        state="idle"
        idle
        className="size-3.5 min-h-3.5! min-w-3.5!"
      />
    );
  }
  if (tab.kind === "terminal") {
    return <SquareTerminal className="size-3.5" strokeWidth={1.8} />;
  }
  if (tab.kind === "files") {
    return <FolderOpen className="size-3.5" strokeWidth={1.8} />;
  }
  return <FileDiff className="size-3.5" strokeWidth={1.8} />;
}
