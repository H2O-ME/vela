/**
 * 侧栏会话列表的时间分组与相对时间。
 *
 * 移植自 ZCode `project-sidebar/timelineDates.ts` 与 `lib/taskListItemPresentation.ts`：
 * - 日期段按本地日历计算（夏令时的一天可能是 23/25 小时，不能毫秒差取整）；
 * - 只给已有顺序插入标题，分页与排序仍归列表 owner；
 * - 「本周」起点按地区习惯（此处 UI 为中文，按周一开始）。
 */

import { t } from "../i18n/messages.js";

export type SidebarTimelineHeadingKind =
  | "today"
  | "yesterday"
  | "daysAgo"
  | "thisWeek"
  | "lastWeek"
  | "thisMonth"
  | "lastMonth"
  | "older";

export interface SidebarTimelineHeading {
  key: string;
  kind: SidebarTimelineHeadingKind;
  days: number | null;
}

// 日期段按本地日历计算。
function calendarDay(timestamp: number): number {
  const date = new Date(timestamp);
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000;
}

/** 与 rows 等长；同一日期段内后续项返回 null（只在顺序变化处插标题）。 */
export function sidebarTimelineHeadings(
  timestamps: readonly number[],
  now: number,
): Array<SidebarTimelineHeading | null> {
  const today = calendarDay(now);
  const date = new Date(now);
  // 中文界面从周一开始；与 ZCode `weekStartsOnSunday = false`（zh-CN）一致。
  const weekStart = today - ((date.getDay() + 6) % 7);
  const monthStart = calendarDay(new Date(date.getFullYear(), date.getMonth(), 1).getTime());
  const lastMonthStart = calendarDay(
    new Date(date.getFullYear(), date.getMonth() - 1, 1).getTime(),
  );
  let previousKey: string | undefined;
  return timestamps.map((timestamp) => {
    const day = calendarDay(timestamp);
    const daysAgo = today - day;
    const kind =
      daysAgo <= 0
        ? "today"
        : daysAgo === 1
          ? "yesterday"
          : daysAgo <= 3
            ? "daysAgo"
            : day >= weekStart
              ? "thisWeek"
              : day >= weekStart - 7
                ? "lastWeek"
                : day >= monthStart
                  ? "thisMonth"
                  : day >= lastMonthStart
                    ? "lastMonth"
                    : "older";
    const key = kind === "daysAgo" ? `${kind}:${daysAgo}` : kind;
    if (key === previousKey) return null;
    previousKey = key;
    return {
      key,
      kind,
      days: kind === "daysAgo" ? daysAgo : null,
    };
  });
}

/** ZCode `taskList.justNow/minutesAgo/hoursAgo/daysAgo`（zh-CN）逐条对齐。 */
export function formatSidebarRelativeTime(timestamp: number, now: number = Date.now()): string {
  const diff = now - timestamp;
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return t("taskList.justNow");
  if (minutes < 60) return t("taskList.minutesAgo", { minutes });

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("taskList.hoursAgo", { hours });

  const days = Math.floor(hours / 24);
  return t("taskList.daysAgo", { days });
}
