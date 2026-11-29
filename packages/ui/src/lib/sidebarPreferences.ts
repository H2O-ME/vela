/**
 * 侧栏偏好。
 *
 * 对齐 ZCode 的两组存储：
 * - `zcode-project-sidebar-preferences` 保存视图与项目展开状态；
 * - `zcode:workspace-shell:sidebar-width-px` 独立保存宽度（拖拽时高频写入，
 *   不能和展开状态混在一个 JSON 里反复序列化）。
 *
 * Vela 只有本地项目，没有远端/设备维度，因此展开状态直接用 projectId 作键。
 */

export type ProjectSidebarView = "projects" | "timeline" | "unread";

const PREFERENCES_KEY = "vela.project-sidebar-preferences";
const WIDTH_KEY = "vela:workspace-shell:sidebar-width-px";
const COLLAPSED_KEY = "vela:workspace-shell:sidebar-collapsed";

/** ZCode `WORKSPACE_SIDEBAR_DEFAULT_WIDTH_PX` / `MIN_WIDTH_PX` 同为 264。 */
export const DEFAULT_SIDEBAR_WIDTH_PX = 264;
export const MIN_SIDEBAR_WIDTH_PX = 264;
/** ZCode `WORKSPACE_SIDEBAR_MAX_WIDTH_RATIO`。 */
export const MAX_SIDEBAR_WIDTH_RATIO = 0.5;

interface Preferences {
  view: ProjectSidebarView;
  expanded: Record<string, boolean>;
}

function readPreferences(): Preferences {
  try {
    const raw = window.localStorage.getItem(PREFERENCES_KEY);
    const parsed =
      raw === null ? null : (JSON.parse(raw) as Partial<Preferences> | null);
    const view =
      parsed?.view === "timeline" ||
      parsed?.view === "unread" ||
      parsed?.view === "projects"
        ? parsed.view
        : "projects";
    const expanded =
      parsed?.expanded && typeof parsed.expanded === "object"
        ? Object.fromEntries(
            Object.entries(parsed.expanded).filter(
              (entry): entry is [string, boolean] =>
                typeof entry[1] === "boolean",
            ),
          )
        : {};
    return { view, expanded };
  } catch {
    return { view: "projects", expanded: {} };
  }
}

function writePreferences(preferences: Preferences): void {
  try {
    window.localStorage.setItem(PREFERENCES_KEY, JSON.stringify(preferences));
  } catch {
    // 受限存储下仍保持当前窗口内的选择，只是下次启动不保留。
  }
}

export function readProjectSidebarView(): ProjectSidebarView {
  return readPreferences().view;
}

export function writeProjectSidebarView(view: ProjectSidebarView): void {
  writePreferences({ ...readPreferences(), view });
}

export function readProjectExpanded(): Record<string, boolean> {
  return readPreferences().expanded;
}

export function writeProjectExpanded(expanded: Record<string, boolean>): void {
  writePreferences({ ...readPreferences(), expanded });
}

/**
 * 一次写入全部项目的展开状态。
 *
 * 对齐 ZCode `useProjectSidebarPreferences.setAllExpanded`（:182-194）：它用一个
 * `setPreferences` 批量合并，不逐项写入——逐项写会互相覆盖（每次都读回旧快照），
 * 最后只有最后一个项目留下新值。Vela 这里同样只序列化一次。
 */
export function writeAllProjectsExpanded(
  projectIds: readonly string[],
  expanded: boolean,
): Record<string, boolean> {
  const next = { ...readPreferences().expanded };
  for (const projectId of projectIds) next[projectId] = expanded;
  writePreferences({ ...readPreferences(), expanded: next });
  return next;
}

/** 宽度下限 264；上限由容器宽度决定，调用方负责再夹一次 50%。 */
export function normalizeSidebarWidth(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(MIN_SIDEBAR_WIDTH_PX, Math.round(value))
    : DEFAULT_SIDEBAR_WIDTH_PX;
}

export function readSidebarWidthPx(): number {
  try {
    const raw = window.localStorage.getItem(WIDTH_KEY);
    return normalizeSidebarWidth(raw === null ? undefined : Number(raw));
  } catch {
    return DEFAULT_SIDEBAR_WIDTH_PX;
  }
}

export function writeSidebarWidthPx(width: number): void {
  try {
    window.localStorage.setItem(
      WIDTH_KEY,
      String(normalizeSidebarWidth(width)),
    );
  } catch {
    // 忽略：窗口关闭后恢复默认宽度不影响当前会话。
  }
}

export function readSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem(COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeSidebarCollapsed(collapsed: boolean): void {
  try {
    window.localStorage.setItem(COLLAPSED_KEY, collapsed ? "1" : "0");
  } catch {
    // 同上。
  }
}
