import { useLayoutEffect, useRef, useState } from "react";
import { Bot, FileDiff, FolderOpen, Plus, SquareTerminal, X } from "lucide-react";
import { WorkflowAgentFace } from "../workflow/WorkflowAgentFace.js";
import { SUBAGENT_WORKFLOW_COLOR } from "../settings/subagentsSettingsShared.js";
import { useToolPresentationCapabilities } from "../workflow/toolPresentationCapabilities.js";
import { cn } from "../../lib/cn.js";
import { sessionTabTitle, type SidePaneTab } from "../../lib/sidePaneTabs.js";
import { Button } from "../ui/button.js";
import { ContextMenu, type ContextMenuPoint } from "../ui/context-menu.js";
import { MenuItem } from "../ui/menu-popover.js";
import { t } from "../../i18n/messages.js";
import { usePanelTabList } from "./usePanelTabList.js";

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
  const tabList = usePanelTabList(activeTabId);
  const restoreFocus = useRef(false);
  const [contextTarget, setContextTarget] = useState<{
    tabId: string;
    point: ContextMenuPoint;
  } | null>(null);
  const [contextOpen, setContextOpen] = useState(false);

  useLayoutEffect(() => {
    if (!restoreFocus.current) return;
    restoreFocus.current = false;
    tabList.ref.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
  }, [tabs, activeTabId, tabList.ref]);

  function closeTab(id: string) {
    restoreFocus.current = contextOpen || !!tabList.ref.current?.contains(document.activeElement);
    setContextOpen(false);
    onClose(id);
  }

  return (
    <div className="flex h-12 min-w-0 shrink-0 items-center gap-1 border-b border-border/50 bg-background px-2 app-drag">
      <div
        {...tabList}
        role="tablist"
        aria-label={t("vela.sidePanel")}
        className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto overscroll-x-contain py-1 [scrollbar-width:none]"
      >
        {tabs.map((tab) => (
          <SidePaneTabButton
            key={tab.id}
            tab={tab}
            active={tab.id === activeTabId}
            onActivate={() => onActivate(tab.id)}
            onClose={() => closeTab(tab.id)}
            onContextMenu={(point) => {
              setContextTarget({ tabId: tab.id, point });
              setContextOpen(true);
            }}
          />
        ))}
      </div>
      <div className="flex shrink-0 items-center gap-1 app-no-drag">
        <Button
          variant="ghost"
          size="icon-md"
          aria-label={t("sidePane.addTab")}
          title={t("sidePane.addTab")}
          onClick={onAdd}
        >
          <Plus className="size-4" strokeWidth={1.8} />
        </Button>
        {trailing}
      </div>
      <ContextMenu
        open={contextOpen}
        point={contextTarget?.point ?? null}
        onClose={() => {
          setContextOpen(false);
          if (contextTarget) document.getElementById(contextTarget.tabId)?.focus({ preventScroll: true });
        }}
      >
        <div
          className="flex flex-col gap-0.5"
          ref={(menu) => {
            if (menu && contextOpen && !menu.contains(document.activeElement)) {
              menu.querySelector("button")?.focus({ preventScroll: true });
            }
          }}
        >
          <MenuItem icon={<X />} onSelect={() => contextTarget && closeTab(contextTarget.tabId)}>
            {t("sidePane.closeCurrentTab")}
          </MenuItem>
          <MenuItem
            icon={<X />}
            disabled={tabs.length <= 1}
            onSelect={() => {
              restoreFocus.current = true;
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
        </div>
      </ContextMenu>
    </div>
  );
}

function SidePaneTabButton({
  tab,
  active,
  onActivate,
  onClose,
  onContextMenu,
}: {
  tab: SidePaneTab;
  active: boolean;
  onActivate(): void;
  onClose(): void;
  onContextMenu(point: ContextMenuPoint): void;
}) {
  const title = tab.kind === "session"
    ? sessionTabTitle(tab.title, t("sidePane.subagent"))
    : tab.title;
  const closeLabel = t("sidePane.closeTab", { title });
  return (
    <div
      role="presentation"
      onAuxClick={(event) => {
        // 中键只关闭，不先激活目标标签。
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
        "group/tab relative flex h-7 min-w-24 max-w-44 flex-[1_1_9.75rem] items-center rounded-lg transition-colors duration-100 app-no-drag",
        active ? "bg-selected font-medium text-selected-foreground" : "text-foreground-subtle hover:bg-hover hover:text-foreground",
      )}
    >
      <button
        id={tab.id}
        type="button"
        role="tab"
        tabIndex={active ? 0 : -1}
        aria-selected={active}
        aria-controls={active ? `panel-${tab.id}` : undefined}
        data-side-pane-tab-id={tab.id}
        title={tab.kind === "files" && tab.previewRelativePath ? tab.previewRelativePath : title}
        onClick={onActivate}
        className="flex h-full w-full min-w-0 cursor-default items-center gap-1 rounded-lg pl-2 pr-7 text-left text-ui-base focus-visible:-outline-offset-2"
      >
        <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center">
          <SidePaneTabIcon tab={tab} />
        </span>
        <span className="truncate">{title}</span>
      </button>
      <Button
        variant="ghost"
        size="icon-xs"
        tabIndex={active ? 0 : -1}
        aria-label={closeLabel}
        title={closeLabel}
        onClick={onClose}
        className={cn(
          "absolute right-1 rounded-md",
          !active && "pointer-events-none opacity-0 group-hover/tab:pointer-events-auto group-hover/tab:opacity-100 group-focus-within/tab:pointer-events-auto group-focus-within/tab:opacity-100",
        )}
      >
        <X className="size-3" strokeWidth={2} />
      </Button>
    </div>
  );
}

function SidePaneTabIcon({ tab }: { tab: SidePaneTab }) {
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
  if (tab.kind === "subagent-directory") return <Bot className="size-3.5" strokeWidth={1.8} />;
  if (tab.kind === "terminal" || tab.kind === "background-bash") return <SquareTerminal className="size-3.5" strokeWidth={1.8} />;
  if (tab.kind === "files") return <FolderOpen className="size-3.5" strokeWidth={1.8} />;
  return <FileDiff className="size-3.5" strokeWidth={1.8} />;
}
