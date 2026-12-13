import {
  ChevronDown,
  ChevronRight,
  Ellipsis,
  Folder,
  FolderOpen,
  Folders,
  ListChevronsDownUp,
  ListChevronsUpDown,
  Loader2,
  MessageCirclePlus,
  Pin,
  Plus,
} from "lucide-react";
import type { Project } from "@vela/shared";
import { Button } from "../ui/button.js";
import { SidebarIconButton } from "../Sidebar.js";
import { t, type MessageId } from "../../i18n/messages.js";
import type { SidebarTimelineHeading } from "../../lib/sidebarTimeline.js";

/**
 * 项目行。
 *
 * 照 ZCode `ProjectNodeContent`（:205-406）的行几何与信息层级：
 * - `ml-2 h-8 rounded-lg pl-2.5 pr-1`，图标槽固定 16px；
 * - **没有 chevron 三角**——展开态由文件夹图标本身表达（ZCode
 *   `ProjectFolderIcon` 用 `Folder/FolderOpen` 切换），三角会让一行里出现
 *   两个等价的展开暗示；
 * - 名称 `text-ui-base` 用 `foreground-subtle`，折叠且项目有未读时在名称后
 *   补一个 6px 蓝点（ZCode `virtual-project-unread`）；
 * - 新建任务与「…」只在 hover / 焦点内出现。
 */
export function SidebarProjectRow({
  project,
  open,
  hasUnread,
  onToggle,
  onContextMenu,
  onCreateTask,
  onOpenMenu,
}: {
  project: Project;
  open: boolean;
  hasUnread: boolean;
  onToggle(): void;
  onContextMenu(event: React.MouseEvent): void;
  onCreateTask(): void;
  onOpenMenu(anchor: HTMLElement): void;
}) {
  return (
    <div
      className="group/project ml-2 mr-1 flex h-8 min-w-0 items-center gap-1 rounded-lg pl-2.5 pr-1 text-[var(--color-foreground-subtle)] transition-colors hover:bg-[var(--color-surface-hover)]"
      onContextMenu={onContextMenu}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex h-8 min-w-0 flex-1 items-center gap-2 text-left hover:text-[var(--color-foreground)]"
      >
        <span className="flex size-4 shrink-0 items-center justify-center">
          {open ? (
            <FolderOpen className="size-4" strokeWidth={1.6} />
          ) : (
            <Folder className="size-4" strokeWidth={1.6} />
          )}
        </span>
        <span className="min-w-0 truncate text-ui-base text-[var(--color-foreground-subtle)]">
          {project.name}
        </span>
        {/* ZCode：未读点只在折叠时显示（展开后逐行有未读点，聚合点会重复表达）。 */}
        {!open && hasUnread ? (
          <span
            role="img"
            aria-label={t("project.hasUnread")}
            className="size-1.5 shrink-0 rounded-full bg-[var(--color-icon-blue)]"
          />
        ) : null}
        {project.pinned ? (
          <Pin
            className="size-3 shrink-0 text-[var(--color-foreground-subtlest)]"
            strokeWidth={2}
          />
        ) : null}
      </button>
      <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover/project:opacity-100 group-focus-within/project:opacity-100 [&:has([data-state=open])]:opacity-100">
        <SidebarIconButton
          label={t("taskList.newThread")}
          onClick={onCreateTask}
        >
          <MessageCirclePlus />
        </SidebarIconButton>
        <SidebarIconButton
          label={t("vela.sidebar.projectActions")}
          onClick={(event) => onOpenMenu(event.currentTarget)}
        >
          <Ellipsis />
        </SidebarIconButton>
      </div>
    </div>
  );
}

/**
 * 「项目」分区头（照 ZCode `WorkspacePurposeSection` + `PurposeSections`）。
 *
 * projects 视图顶部即分区头：标题「项目」+ hover 展开/折叠全部 +
 * 添加项目（Plus）。ZCode 的「全部展开/折叠」与「添加项目」都在这里，
 * 不在列表头。此前 Vela 把这两钮放在列表头，造成列表头三件套外的臃肿。
 *
 * 分区折叠语义照 ZCode `CollapsibleContent`：收起时只藏分区内容（项目行与
 * 任务区），分区头本身常驻（标题 + chevron + action）。Vela 不做分区排序
 * 拖拽（无 PurposeSections 层），标题钮只切换本分区开合。
 */
export function SidebarProjectsSectionHeader({
  open,
  hasExpandedProjects,
  addingProject = false,
  onToggle,
  onToggleAllProjects,
  onAddProject,
}: {
  open: boolean;
  hasExpandedProjects: boolean;
  addingProject?: boolean;
  onToggle(): void;
  onToggleAllProjects(): void;
  onAddProject(): void;
}) {
  return (
    <div className="group/purpose-section relative min-w-0">
      <div className="ml-2 mr-1 flex h-7 min-w-0 items-center">
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="flex h-7 min-w-0 flex-1 touch-none items-center gap-1 px-2.5 text-left text-ui-base font-medium text-[var(--color-foreground-subtlest)] outline-none transition-colors hover:text-[var(--color-foreground)] focus-visible:text-[var(--color-foreground)]"
        >
          <span className="min-w-0 truncate">{t("project.projects")}</span>
          {open ? (
            <ChevronDown className="size-3.5 shrink-0 opacity-0 transition-opacity group-hover/purpose-section:opacity-100 group-focus-within/purpose-section:opacity-100 [@media(hover:none)]:opacity-100" />
          ) : (
            <ChevronRight className="size-3.5 shrink-0 opacity-0 transition-opacity group-hover/purpose-section:opacity-100 group-focus-within/purpose-section:opacity-100 [@media(hover:none)]:opacity-100" />
          )}
        </button>
        <div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover/purpose-section:opacity-100 group-focus-within/purpose-section:opacity-100 [@media(hover:none)]:opacity-100">
          <SidebarIconButton
            label={t(
              hasExpandedProjects ? "project.collapseAll" : "project.expandAll",
            )}
            onClick={onToggleAllProjects}
          >
            {hasExpandedProjects ? (
              <ListChevronsDownUp />
            ) : (
              <ListChevronsUpDown />
            )}
          </SidebarIconButton>
          <SidebarIconButton
            label={t("workspaceSidebar.addProject")}
            disabled={addingProject}
            onClick={onAddProject}
          >
            {addingProject ? <Loader2 className="animate-spin" /> : <Plus />}
          </SidebarIconButton>
        </div>
      </div>
    </div>
  );
}

/**
 * 日期段标题，文案与样式照 ZCode `ProjectTaskRows` 标题行（pt-2/pb-1）。
 *
 * 比例对照截图（2026-12-13）：此前自创的 pt-3.5/pb-1.5 把分组间距拉得
 * 比 ZCode 大一倍多，列表看起来比实际任务数稀疏——回退到 ZCode 原值。
 */
export function SessionDateHeading({
  heading,
}: {
  heading: SidebarTimelineHeading;
}) {
  const label =
    heading.kind === "daysAgo"
      ? t("taskTimeline.daysAgo", { days: heading.days ?? 0 })
      : t(HEADING_MESSAGE_IDS[heading.kind]);

  return (
    <h3
      data-sidebar-timeline-date-heading={heading.key}
      className="px-2.5 pb-1 pt-2 text-ui-base font-medium text-[var(--color-foreground-subtle)]"
    >
      {label}
    </h3>
  );
}

const HEADING_MESSAGE_IDS: Record<
  Exclude<SidebarTimelineHeading["kind"], "daysAgo">,
  MessageId
> = {
  today: "taskTimeline.today",
  yesterday: "taskTimeline.yesterday",
  thisWeek: "taskTimeline.thisWeek",
  lastWeek: "taskTimeline.lastWeek",
  thisMonth: "taskTimeline.thisMonth",
  lastMonth: "taskTimeline.lastMonth",
  older: "taskTimeline.older",
};

export function EmptyProjects({
  onAdd,
  adding,
}: {
  onAdd(): void;
  adding: boolean;
}) {
  return (
    <div className="flex flex-col items-start gap-2 px-4 py-2">
      <p className="text-ui-base leading-relaxed text-[var(--color-foreground-subtlest)]">
        {t("vela.emptyProjects")}
      </p>
      <Button variant="secondary" size="sm" onClick={onAdd} disabled={adding}>
        {adding ? (
          <Loader2 className="size-3.5 animate-spin" strokeWidth={1.8} />
        ) : (
          <FolderOpen className="size-3.5" strokeWidth={1.8} />
        )}
        {t("vela.openFolder")}
      </Button>
    </div>
  );
}
