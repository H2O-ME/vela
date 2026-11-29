import { Fragment, type ReactNode } from "react";
import type { Project, Session } from "@vela/shared";
import type { SidebarTimelineHeading } from "../../lib/sidebarTimeline.js";
import type { ProjectSidebarView } from "../../lib/sidebarPreferences.js";
import { t } from "../../i18n/messages.js";
import { SessionDateHeading, SidebarProjectRow } from "./SidebarParts.js";

/**
 * 侧栏任务区的三种视图（从 ProjectSidebar 拆出，行数上限）。
 *
 * 只负责排版；选择、重命名、右键、展开状态都由宿主以回调注入。
 * - projects：项目分组，展开后显示项目内任务；
 * - timeline：跨项目按更新时间倒序，带日期分组标题；
 * - unread：跨项目按 unreadAt 倒序，不分组（与 ZCode chronological 一致）。
 */
export function SidebarSessionViews({
  view,
  projects,
  sessionsByProject,
  timelineSessions,
  unreadSessions,
  headings,
  projectNames,
  isProjectExpanded,
  onToggleProject,
  onProjectContextMenu,
  onCreateTaskInProject,
  onOpenProjectMenu,
  renderSessionRow,
}: {
  view: ProjectSidebarView;
  projects: readonly Project[];
  sessionsByProject: ReadonlyMap<string, Session[]>;
  timelineSessions: readonly Session[];
  unreadSessions: readonly Session[];
  headings: readonly (SidebarTimelineHeading | null)[];
  projectNames: ReadonlyMap<string, string>;
  isProjectExpanded(projectId: string): boolean;
  onToggleProject(projectId: string): void;
  onProjectContextMenu(project: Project, event: React.MouseEvent): void;
  onCreateTaskInProject(projectId: string): void;
  onOpenProjectMenu(project: Project, anchor: HTMLElement): void;
  renderSessionRow(
    session: Session,
    workspaceLabel: string,
    variant: "default" | "timeline",
  ): ReactNode;
}) {
  if (view === "projects") {
    return (
      <div className="flex flex-col gap-1">
        {projects.map((project) => {
          const projectSessions = sessionsByProject.get(project.id) ?? [];
          const open = isProjectExpanded(project.id);
          // ZCode `projectHasUnread`：项目下任一任务 unreadAt 非空即算未读；
          // 折叠时才画出聚合点，展开后逐行各自有未读点。
          const hasUnread = projectSessions.some(
            (session) => session.unreadAt !== null,
          );
          return (
            <section key={project.id} className="min-w-0">
              <SidebarProjectRow
                project={project}
                open={open}
                hasUnread={hasUnread}
                onToggle={() => onToggleProject(project.id)}
                onContextMenu={(event) => onProjectContextMenu(project, event)}
                onCreateTask={() => onCreateTaskInProject(project.id)}
                onOpenMenu={(anchor) => onOpenProjectMenu(project, anchor)}
              />

              {open ? (
                projectSessions.length === 0 ? (
                  <div className="px-8.5 py-2 text-ui-base text-[var(--color-foreground-subtlest)]">
                    {t("taskList.noTasks")}
                  </div>
                ) : (
                  <div className="mt-0.5 flex flex-col gap-0.5 pl-3 pr-2">
                    {projectSessions.map((session) =>
                      renderSessionRow(session, project.name, "default"),
                    )}
                  </div>
                )
              ) : null}
            </section>
          );
        })}
      </div>
    );
  }

  if (view === "timeline") {
    return (
      <div className="px-2">
        {timelineSessions.length === 0 ? (
          <div className="px-8.5 py-2 text-ui-base text-[var(--color-foreground-subtlest)]">
            {t("taskList.noTasks")}
          </div>
        ) : (
          timelineSessions.map((session, index) => (
            <Fragment key={session.id}>
              {headings[index] ? (
                <SessionDateHeading heading={headings[index]} />
              ) : null}
              {renderSessionRow(
                session,
                projectNames.get(session.projectId) ?? "",
                "timeline",
              )}
            </Fragment>
          ))
        )}
      </div>
    );
  }

  return (
    <div className="px-2">
      {unreadSessions.length === 0 ? (
        <div className="px-8.5 py-2 text-ui-base text-[var(--color-foreground-subtlest)]">
          {t("taskList.noUnreadTasks")}
        </div>
      ) : (
        unreadSessions.map((session) =>
          renderSessionRow(
            session,
            projectNames.get(session.projectId) ?? "",
            "timeline",
          ),
        )
      )}
    </div>
  );
}
