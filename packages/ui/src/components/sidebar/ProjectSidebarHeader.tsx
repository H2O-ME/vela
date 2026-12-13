import { useRef, useState } from "react";
import { Bell, Clock, Folder, ListFilter, Loader2, Search } from "lucide-react";
import { SidebarIconButton, SidebarListHeader } from "../Sidebar.js";
import { MenuItem, MenuPopover } from "../ui/menu-popover.js";
import { t } from "../../i18n/messages.js";
import type { ProjectSidebarView } from "../../lib/sidebarPreferences.js";

/**
 * 列表头 + 视图菜单（照 ZCode `ProjectSidebarListHeader.tsx`）。
 *
 * 结构只保留 ZCode 的三件：标题、搜索（Ctrl/Cmd+K）、视图菜单
 * （按项目 / 最近更新 / 按未读）。
 *
 * 「添加项目 +」与「全部展开/折叠」不在这里：ZCode 把它们放在
 * 「项目」分区的标题行 action 里（`PurposeSections`），
 * Vela 无 PurposeSections 分区层，projects 视图顶部即分区头，
 * 见 `SidebarSessionViews` 的分区头接线。此文件不再承载这两个动作。
 *
 * Vela 没有任务分组数据源（grouped 视图），菜单只有三项；
 * 其余图标照 ZCode：`Folder` / `Clock` / `Bell`。
 */
export function ProjectSidebarHeader({
  view,
  onChangeView,
  loadingSessions,
  onOpenSearch,
}: {
  view: ProjectSidebarView;
  onChangeView(view: ProjectSidebarView): void;
  loadingSessions: boolean;
  onOpenSearch(): void;
}) {
  const viewButtonRef = useRef<HTMLButtonElement | null>(null);
  const [viewMenuOpen, setViewMenuOpen] = useState(false);

  return (
    <>
      <SidebarListHeader
        title={t("taskList.title")}
        action={
          <>
            {loadingSessions ? (
              <Loader2
                className="mr-0.5 size-3.5 shrink-0 animate-spin text-[var(--color-foreground-subtle)]"
                strokeWidth={1.8}
              />
            ) : null}
            <SidebarIconButton
              label={`${t("vela.sidebar.searchTitle")}（${window.vela?.platform === "darwin" ? "⌘K" : "Ctrl+K"}）`}
              title={`${t("vela.sidebar.searchTitle")}（${window.vela?.platform === "darwin" ? "⌘K" : "Ctrl+K"}）`}
              onClick={onOpenSearch}
            >
              <Search />
            </SidebarIconButton>
            <SidebarIconButton
              buttonRef={viewButtonRef}
              label={t("project.view")}
              active={viewMenuOpen}
              onClick={() => setViewMenuOpen((open) => !open)}
            >
              <ListFilter />
            </SidebarIconButton>
          </>
        }
      />

      <MenuPopover
        open={viewMenuOpen}
        onClose={() => setViewMenuOpen(false)}
        anchorRef={viewButtonRef}
        side="bottom"
        align="end"
        className="w-44"
      >
        <MenuItem
          icon={<Folder />}
          selected={view === "projects"}
          onSelect={() => {
            setViewMenuOpen(false);
            onChangeView("projects");
          }}
        >
          {t("project.viewByProject")}
        </MenuItem>
        <MenuItem
          icon={<Clock />}
          selected={view === "timeline"}
          onSelect={() => {
            setViewMenuOpen(false);
            onChangeView("timeline");
          }}
        >
          {t("project.viewRecentlyUpdated")}
        </MenuItem>
        <MenuItem
          icon={<Bell />}
          selected={view === "unread"}
          onSelect={() => {
            setViewMenuOpen(false);
            onChangeView("unread");
          }}
        >
          {t("project.viewUnread")}
        </MenuItem>
      </MenuPopover>
    </>
  );
}
