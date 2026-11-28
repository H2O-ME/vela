import { ChevronDown, ChevronRight, Ellipsis, Folder, FolderOpen, Loader2, MessageCirclePlus, Pin } from "lucide-react";
import type { Project } from "@vela/shared";
import { Button } from "../ui/button.js";
import { SidebarIconButton } from "../Sidebar.js";
import { t, type MessageId } from "../../i18n/messages.js";
import type { SidebarTimelineHeading } from "../../lib/sidebarTimeline.js";

/**
 * 项目行。
 *
 * 照 ZCode `ProjectNodeContent` 的行几何：`ml-2 h-8 rounded-lg pl-2.5`，
 * 折叠箭头 + 文件夹 + 名称 + 置顶标记；新增任务与更多操作只在 hover /
 * 键盘焦点时出现，避免每行常驻两个图标抢注意力。
 */
export function SidebarProjectRow({
  project,
  open,
  onToggle,
  onContextMenu,
  onCreateTask,
  onOpenMenu,
}: {
  project: Project;
  open: boolean;
  onToggle(): void;
  onContextMenu(event: React.MouseEvent): void;
  onCreateTask(): void;
  onOpenMenu(anchor: HTMLElement): void;
}) {
  return (
    <div
      className="group/project ml-2 mr-1 flex h-8 min-w-0 items-center rounded-lg pl-2.5 pr-1 text-[var(--color-foreground-subtle)] transition-colors hover:bg-[var(--color-surface-hover)]"
      onContextMenu={onContextMenu}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex h-8 min-w-0 flex-1 items-center gap-1.5 text-left"
      >
        {open ? (
          <ChevronDown className="size-3.5 shrink-0" strokeWidth={2} />
        ) : (
          <ChevronRight className="size-3.5 shrink-0" strokeWidth={2} />
        )}
        <Folder className="size-4 shrink-0" strokeWidth={1.8} />
        <span className="min-w-0 truncate text-ui-base font-medium text-[var(--color-foreground)]">
          {project.name}
        </span>
        {project.pinned ? (
          <Pin
            className="size-3 shrink-0 text-[var(--color-foreground-subtlest)]"
            strokeWidth={2}
          />
        ) : null}
      </button>
      <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover/project:opacity-100 group-focus-within/project:opacity-100">
        <SidebarIconButton label={t("taskList.newThread")} onClick={onCreateTask}>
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

/** 日期段标题，文案与样式照 ZCode `ProjectTaskRows` 标题行。 */
export function SessionDateHeading({ heading }: { heading: SidebarTimelineHeading }) {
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

export function EmptyProjects({ onAdd, adding }: { onAdd(): void; adding: boolean }) {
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
