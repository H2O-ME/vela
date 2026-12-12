import { useRef, useState } from "react";
import {
  Bell,
  Clock,
  Folder,
  ListChevronsDownUp,
  ListChevronsUpDown,
  ListFilter,
  Loader2,
  Plus,
  Search,
} from "lucide-react";
import { SidebarIconButton, SidebarListHeader } from "../Sidebar.js";
import { MenuItem, MenuPopover } from "../ui/menu-popover.js";
import { t } from "../../i18n/messages.js";
import type { ProjectSidebarView } from "../../lib/sidebarPreferences.js";

/**
 * 列表头 + 视图菜单。
 *
 * 拆自 `ProjectSidebar`（对齐 ZCode 把 `ProjectSidebarListHeader` 独立成文件的做法），
 * 也让宿主保持在 600 行上限内。结构照 ZCode（`ProjectSidebarListHeader.tsx`）：
 *
 *   标题（`text-ui-base font-medium foreground-subtle`）
 *   ├ 加载中转圈
 *   ├ 搜索（Ctrl/Cmd+K）
 *   ├ 全部展开 / 折叠（仅「按项目」视图）
 *   └ 视图菜单：按项目 / 最近更新 / 按未读
 *
 * 四项图标照 ZCode：`Folder` / `Hash` / `Clock` / `Bell`。Vela 没有任务分组
 * 数据源，所以不提供 grouped 视图；其余三项与 ZCode 同名同图标。
 *
 * 「添加项目 +」钮（照 ZCode `PurposeSections` 的项目分区 action）：
 * 分区标题在「按项目」视图时即列表头本身，加号钮放标题右侧动作区首位，
 * 不再占一整行导航（审计：导航行自创问题）。
 */
export function ProjectSidebarHeader({
  view,
  onChangeView,
  loadingSessions,
  hasExpandedProjects,
  canToggleProjects,
  onToggleAllProjects,
  onOpenSearch,
  onAddProject,
  addingProject = false,
}: {
  view: ProjectSidebarView;
  onChangeView(view: ProjectSidebarView): void;
  loadingSessions: boolean;
  hasExpandedProjects: boolean;
  canToggleProjects: boolean;
  onToggleAllProjects(): void;
  onOpenSearch(): void;
  onAddProject(): void;
  addingProject?: boolean;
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
              label={t("workspaceSidebar.addProject")}
              disabled={addingProject}
              onClick={onAddProject}
            >
              {addingProject ? (
                <Loader2 className="animate-spin" />
              ) : (
                <Plus />
              )}
            </SidebarIconButton>
            <SidebarIconButton
              label={`${t("vela.sidebar.searchTitle")}（${window.vela?.platform === "darwin" ? "⌘K" : "Ctrl+K"}）`}
              title={`${t("vela.sidebar.searchTitle")}（${window.vela?.platform === "darwin" ? "⌘K" : "Ctrl+K"}）`}
              onClick={onOpenSearch}
            >
              <Search />
            </SidebarIconButton>
            {/* 全部展开 / 折叠：ZCode 把它放在「项目」分区标题的 action 里
                （`PurposeSections` 的 expandAll/collapseAll）；Vela 的列表头是
                唯一的常驻动作区，放这里语义一致。只在「按项目」视图出现。 */}
            {view === "projects" && canToggleProjects ? (
              <SidebarIconButton
                label={t(
                  hasExpandedProjects
                    ? "project.collapseAll"
                    : "project.expandAll",
                )}
                onClick={onToggleAllProjects}
              >
                {hasExpandedProjects ? (
                  <ListChevronsDownUp />
                ) : (
                  <ListChevronsUpDown />
                )}
              </SidebarIconButton>
            ) : null}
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
