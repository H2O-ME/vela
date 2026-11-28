import type { Session } from "@vela/shared";

/**
 * 任务列表两层排序（照 ZCode `lib/taskListOrdering.ts` 的宿主化改写）：
 * 运行任务整体置顶并按创建时间稳定排序，非运行任务再按时间降序。
 *
 * 为什么 running 层禁止读 updatedAt（包括次级排序）：并发的运行会话会随
 * 每个流式/工具事件刷新 updatedAt，两行会不断互换位置。运行层用
 * createdAt 决胜、id 兜底——都不会随事件变化。
 */

/** 运行层成员：prewarming / running（ZCode `taskListRowActivity` 同口径）。 */
export function isSessionRowActive(session: Session): boolean {
  return session.phase === "running" || session.phase === "prewarming";
}

export function compareSessionListItemsWithRunningFirst(left: Session, right: Session): number {
  const leftRunning = isSessionRowActive(left);
  const rightRunning = isSessionRowActive(right);
  if (leftRunning !== rightRunning) {
    return leftRunning ? -1 : 1;
  }
  if (leftRunning) {
    if (right.createdAt !== left.createdAt) {
      return right.createdAt - left.createdAt;
    }
    // running 层禁止以 updatedAt 决胜；id 是不会随事件变化的稳定 tie-break。
    return right.id.localeCompare(left.id);
  }
  if (right.updatedAt !== left.updatedAt) {
    return right.updatedAt - left.updatedAt;
  }
  if (right.createdAt !== left.createdAt) {
    return right.createdAt - left.createdAt;
  }
  return right.id.localeCompare(left.id);
}
