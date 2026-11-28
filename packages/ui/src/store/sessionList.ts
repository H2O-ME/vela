import type { Session, SessionChange } from "@vela/shared";

/**
 * 把服务端推送的会话变更合并进侧栏列表（纯函数）。
 *
 * 规则与 `list({})` 保持一致：
 * - 删除 → 移出列表；
 * - 归档 → 移出列表（默认查询不过滤已归档）；
 * - 其余 → 已存在原位替换（阶段变化不该让行跳位），新会话置顶（最近使用）。
 *
 * 单独放文件：store 的会话列表逻辑与动作装配分开，store 文件保持在行数上限内。
 */
export function applySessionChangeToSessions(
  sessions: readonly Session[],
  change: SessionChange,
): Session[] {
  if (change.kind === "removed") {
    return sessions.filter((entry) => entry.id !== change.sessionId);
  }
  const session = change.session;
  if (session.archived) {
    return sessions.filter((entry) => entry.id !== session.id);
  }
  const exists = sessions.some((entry) => entry.id === session.id);
  return exists
    ? sessions.map((entry) => (entry.id === session.id ? session : entry))
    : [session, ...sessions];
}
