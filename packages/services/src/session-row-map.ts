import {
  isSessionEnded,
  type Session,
  type SessionKind,
  type SessionMetaState,
  type SessionPermissionMode,
  type SessionPhase,
} from "@vela/shared";

/**
 * sessions 表行 → Session 协议对象（从 session-repository.ts 拆出 —— 单文件
 * 超出架构 600 行上限；映射是纯函数，不持状态，独立成文件便于单独测试）。
 */

export interface SessionDbRow {
  id: string;
  project_id: string;
  title: string;
  title_source: string;
  status: string;
  provider_id: string | null;
  model_id: string | null;
  reasoning_level: string | null;
  permission_mode: string;
  archived: number;
  pinned: number;
  unread_at: number | null;
  deleted_at: number | null;
  session_kind: string | null;
  parent_session_id: string | null;
  seq: number;
  created_at: number;
  updated_at: number;
}

/** 库里的 session_kind 只写封闭枚举；脏值按 interactive 处理（旧行 NULL 同语义）。 */
function toSessionKind(value: string | null): SessionKind {
  return value === "subagent_child" || value === "workflow_child"
    ? value
    : "interactive";
}

export function toSession(row: SessionDbRow): Session {
  const phase = row.status as SessionPhase;
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    titleSource: row.title_source as SessionMetaState["titleSource"],
    phase,
    sessionEnded: isSessionEnded(phase),
    model:
      row.provider_id && row.model_id
        ? {
            providerId: row.provider_id,
            modelId: row.model_id,
            // 档位随会话持久化（照 ZCode options.reasoningLevel）；旧会话缺值省略 options。
            ...(row.reasoning_level ? { options: { reasoningLevel: row.reasoning_level } } : {}),
          }
        : null,
    permissionMode: row.permission_mode as SessionPermissionMode,
    archived: row.archived === 1,
    pinned: row.pinned === 1,
    unreadAt: row.unread_at,
    sessionKind: toSessionKind(row.session_kind),
    parentSessionId: row.parent_session_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
