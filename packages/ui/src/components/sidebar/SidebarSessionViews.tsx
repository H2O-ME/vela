import { Fragment, useState, type ReactNode } from "react";
import type { Project, Session } from "@vela/shared";
import type { SidebarTimelineHeading } from "../../lib/sidebarTimeline.js";
import type { ProjectSidebarView } from "../../lib/sidebarPreferences.js";
import { t } from "../../i18n/messages.js";
import { compareSessionListItemsWithRunningFirst } from "../../lib/taskListOrdering.js";
import {
  SessionDateHeading,
  SidebarProjectRow,
  SidebarProjectsSectionHeader,
} from "./SidebarParts.js";

/**
 * 侧栏任务区的三种视图（从 ProjectSidebar 拆出，行数上限）。
 *
 * 只负责排版；选择、重命名、右键、展开状态都由宿主以回调注入。
 * 结构照 ZCode `ProjectTaskRows` + `PurposeSections`：
 * - projects：顶部「项目」分区头（展开全部/添加项目在其 action 里）；
 *   置顶任务跨项目提升为「已置顶」区（h3），项目内列表排除置顶任务；
 *   项目下任务容器 `pl-2 pt-1`、每行外层 `py-px`；
 * - timeline / unread：`px-2` wrapper，日期标题只在 timeline 出现，
 *   两者都按 20 条分页累增（「显示更多」）。
 *
 * anchored 行渲染统一走宿主的 renderSessionRow；本组件只决定分组与分页。
 */

const PROJECT_PAGE_SIZE = 5;
const CHRONOLOGICAL_PAGE_SIZE = 20;
const PINNED_PAGE_SIZE = 20;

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
  onAddProject,
  addingProject = false,
  onToggleAllProjects,
  hasExpandedProjects,
  listLimit,
  onShowMore,
  pinnedShowAll,
  onTogglePinnedShowAll,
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
  /** 「项目」分区头 action：添加项目（ZCode `virtual-project-add`）。 */
  onAddProject(): void;
  addingProject?: boolean;
  onToggleAllProjects(): void;
  hasExpandedProjects: boolean;
  /** timeline/unread 当前可见条数（宿主分页状态）。 */
  listLimit: number;
  onShowMore(): void;
  pinnedShowAll: boolean;
  onTogglePinnedShowAll(): void;
  renderSessionRow(
    session: Session,
    workspaceLabel: string,
    variant: "default" | "timeline",
  ): ReactNode;
}) {
  // 分页展开状态：projects 视图按项目各记一份「显示更多」（ZCode 每项目 5 条起）。
  const [projectLimits, setProjectLimits] = useState<Record<string, number>>(
    {},
  );
  // 分区开合照 ZCode `WorkspacePurposeSection` 的 Collapsible：默认展开，
  // 收起只藏分区内容（项目行与任务区），分区头本身常驻。
  const [projectsSectionOpen, setProjectsSectionOpen] = useState(true);

  if (view === "projects") {
    // 置顶任务跨项目提升（照 ZCode `kind === "pinned"`）：
    // 与 ZCode 同走运行优先两层序（`compareZCodeTaskListItems`），不是纯更新时间序；
    // sessionsByProject 是按项目分组的两层序投影，跨项目合并后按同一比较器重排。
    // 项目内列表排除置顶任务（ZCode `selectProjectRows` 同款），
    // 置顶项目本体仍留在项目列表里、位置不变。
    const pinnedTasks = projects
      .flatMap((project) =>
        (sessionsByProject.get(project.id) ?? [])
          .filter((session) => session.pinned)
          .map((session) => ({ session, projectName: project.name })),
      )
      .sort((left, right) =>
        compareSessionListItemsWithRunningFirst(left.session, right.session),
      );
    const visiblePinned = pinnedShowAll
      ? pinnedTasks
      : pinnedTasks.slice(0, PINNED_PAGE_SIZE);
    const hasExpandedAny = hasExpandedProjects;

    return (
      <div className="grid grid-cols-1 gap-3">
        <div>
          <SidebarProjectsSectionHeader
            open={projectsSectionOpen}
            hasExpandedProjects={hasExpandedAny}
            addingProject={addingProject}
            onToggle={() => setProjectsSectionOpen((v) => !v)}
            onToggleAllProjects={onToggleAllProjects}
            onAddProject={onAddProject}
          />

          {/* 分区内容照 ZCode CollapsibleContent：收起时整体隐藏，逐项目
              展开状态由项目行 own，不与分区开合混用。 */}
          {projectsSectionOpen ? (
          <div className="pl-2 pt-1">
              {pinnedTasks.length > 0 ? (
                <div>
                  <h3 className="px-2.5 py-1 text-ui-base font-medium text-[var(--color-foreground-subtlest)]">
                    {t("taskList.pinnedSection")}
                  </h3>
                  {visiblePinned.map(({ session, projectName }) => (
                    <div key={session.id} className="py-px">
                      {renderSessionRow(session, projectName, "default")}
                    </div>
                  ))}
                  {pinnedTasks.length > PINNED_PAGE_SIZE ? (
                    <ShowMoreButton
                      expanded={pinnedShowAll}
                      onClick={onTogglePinnedShowAll}
                    />
                  ) : null}
                </div>
              ) : null}

              {projects.map((project) => {
                const allSessions = sessionsByProject.get(project.id) ?? [];
                // ZCode `selectProjectRows(kind=project)`：排除置顶与已归档。
                const projectSessions = allSessions.filter(
                  (session) => !session.pinned && !session.archived,
                );
                const open = isProjectExpanded(project.id);
                // ZCode `projectHasUnread`：不排除置顶，按项目归属统计蓝点；
                // 已归档任务已被 store 移出列表，口径与 ZCode 一致。
                const hasUnread = allSessions.some(
                  (session) => session.unreadAt !== null,
                );
                const limit = projectLimits[project.id] ?? PROJECT_PAGE_SIZE;
                const visible = projectSessions.slice(0, limit);
                const hasMore = projectSessions.length > limit;

                return (
                  <section key={project.id} className="min-w-0">
                    <SidebarProjectRow
                      project={project}
                      open={open}
                      hasUnread={hasUnread}
                      onToggle={() => onToggleProject(project.id)}
                      onContextMenu={(event) =>
                        onProjectContextMenu(project, event)
                      }
                      onCreateTask={() => onCreateTaskInProject(project.id)}
                      onOpenMenu={(anchor) => onOpenProjectMenu(project, anchor)}
                    />

                    {open ? (
                      projectSessions.length === 0 ? (
                        <div className="px-8.5 py-2 text-ui-base text-[var(--color-foreground-subtlest)]">
                          {t("taskList.noTasks")}
                        </div>
                      ) : (
                        <div>
                          {visible.map((session) => (
                            <div key={session.id} className="py-px">
                              {renderSessionRow(
                                session,
                                project.name,
                                "default",
                              )}
                            </div>
                          ))}
                          {hasMore ? (
                            <ShowMoreButton
                              expanded={false}
                              onClick={() =>
                                setProjectLimits((prev) => ({
                                  ...prev,
                                  [project.id]:
                                    (prev[project.id] ?? PROJECT_PAGE_SIZE) +
                                    PROJECT_PAGE_SIZE,
                                }))
                              }
                            />
                          ) : null}
                        </div>
                      )
                    ) : null}
                  </section>
                );
              })}
          </div>
          ) : null}
        </div>
      </div>
    );
  }

  if (view === "timeline") {
    const visible = timelineSessions.slice(0, listLimit);
    return (
      <div className="pl-2 pr-1">
        {timelineSessions.length === 0 ? (
          <div className="px-8.5 py-2 text-ui-base text-[var(--color-foreground-subtlest)]">
            {t("taskList.noTasks")}
          </div>
        ) : (
          <>
            {visible.map((session, index) => (
              <Fragment key={session.id}>
                {headings[index] ? (
                  <SessionDateHeading heading={headings[index]} />
                ) : null}
                <div className="py-px">
                  {renderSessionRow(
                    session,
                    projectNames.get(session.projectId) ?? "",
                    "timeline",
                  )}
                </div>
              </Fragment>
            ))}
            {timelineSessions.length > listLimit ? (
              <ShowMoreButton expanded={false} onClick={onShowMore} />
            ) : null}
          </>
        )}
      </div>
    );
  }

  const visibleUnread = unreadSessions.slice(0, listLimit);
  return (
    <div className="pl-2 pr-1">
      {unreadSessions.length === 0 ? (
        <div className="px-8.5 py-2 text-ui-base text-[var(--color-foreground-subtlest)]">
          {t("taskList.noUnreadTasks")}
        </div>
      ) : (
        <>
          {visibleUnread.map((session) => (
            <div key={session.id} className="py-px">
              {renderSessionRow(
                session,
                projectNames.get(session.projectId) ?? "",
                "timeline",
              )}
            </div>
          ))}
          {unreadSessions.length > listLimit ? (
            <ShowMoreButton expanded={false} onClick={onShowMore} />
          ) : null}
        </>
      )}
    </div>
  );
}

export { CHRONOLOGICAL_PAGE_SIZE };

/**
 * 「显示更多/显示更少」（照 ZCode `ProjectTaskRows` 的 show-more 按钮）。
 *
 * ml-8.5 与任务标题左缘对齐（leading 槽 16px + gap 8px + 行左内边距），
 * 与项目内空态同一缩进基准。
 */
function ShowMoreButton({
  expanded,
  onClick,
}: {
  expanded: boolean;
  onClick(): void;
}) {
  return (
    <button
      type="button"
      data-task-list-show-more="true"
      onClick={onClick}
      className="ml-8.5 h-auto p-0 text-ui-base text-[var(--color-foreground-subtlest)] transition-colors hover:bg-transparent hover:text-[var(--color-foreground)] focus-visible:text-[var(--color-foreground)]"
    >
      {expanded ? t("taskList.showLess") : t("taskList.showMore")}
    </button>
  );
}
