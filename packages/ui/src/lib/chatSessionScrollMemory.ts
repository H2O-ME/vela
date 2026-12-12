/**
 * 会话滚动记忆（照 ZCode `lib/chatSessionScrollMemory.ts` 移植）。
 *
 * Timeline 虚拟化后 scrollTop 不再直接等于「第几行」——恢复位置要按
 * (workspace, session) 记住当时的 scrollTop/scrollHeight/clientHeight，
 * 切回时按最大可滚距离钳制。记忆是纯内存 LRU（200 上限），不落盘：
 * 冷启动后从底部开始，与 ZCode 同语义。
 */

export interface ChatSessionScrollMemoryState {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  wasPinnedToBottom?: boolean;
  updatedAt: number;
}

export const CHAT_SESSION_SCROLL_MEMORY_MAX_ENTRIES = 200;

const chatSessionScrollMemory = new Map<string, ChatSessionScrollMemoryState>();

function normalizeKeyPart(value?: string | null): string | null {
  const normalized = value?.trim();
  return normalized ? normalized : null;
}

function touchChatSessionScrollMemoryEntry(
  key: string,
  state: ChatSessionScrollMemoryState,
): ChatSessionScrollMemoryState {
  chatSessionScrollMemory.delete(key);
  chatSessionScrollMemory.set(key, state);
  return state;
}

function pruneChatSessionScrollMemory(): void {
  while (chatSessionScrollMemory.size > CHAT_SESSION_SCROLL_MEMORY_MAX_ENTRIES) {
    const oldestKey = chatSessionScrollMemory.keys().next().value;
    if (!oldestKey) {
      return;
    }

    chatSessionScrollMemory.delete(oldestKey);
  }
}

/**
 * 滚动记忆键：workspace（优先 identity）+ pane + session/task 作用域。
 * Vela 单窗口无 paneId 时退化为 workspace::session；无 workspace 返回 null
 * （草稿态没有稳定会话位置，不记忆）。
 */
export function buildChatSessionScrollMemoryKey({
  workspacePath,
  workspaceIdentity,
  paneId,
  sessionId,
  taskId,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  paneId?: string;
  sessionId?: string | null;
  taskId?: string | null;
}): string | null {
  const workspaceKey = normalizeKeyPart(workspaceIdentity) ?? normalizeKeyPart(workspacePath);
  const paneScope = normalizeKeyPart(paneId);
  const sessionScope = normalizeKeyPart(sessionId);
  const taskScope = normalizeKeyPart(taskId);
  if (!workspaceKey) {
    return null;
  }

  const rendererScope = paneScope ? `${workspaceKey}::pane:${paneScope}` : workspaceKey;

  if (sessionScope) {
    return `${rendererScope}::session:${sessionScope}`;
  }

  return taskScope ? `${rendererScope}::task:${taskScope}` : null;
}

export function migrateTaskScrollMemoryToSession({
  workspacePath,
  workspaceIdentity,
  paneId,
  sessionId,
  taskId,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  paneId?: string;
  sessionId?: string | null;
  taskId?: string | null;
}): string | null {
  const sessionKey = buildChatSessionScrollMemoryKey({
    workspacePath,
    workspaceIdentity,
    paneId,
    sessionId,
    taskId: null,
  });
  const fallbackTaskKey = buildChatSessionScrollMemoryKey({
    workspacePath,
    workspaceIdentity,
    paneId,
    sessionId: null,
    taskId,
  });

  if (!sessionKey || !fallbackTaskKey || sessionKey === fallbackTaskKey) {
    return sessionKey ?? fallbackTaskKey;
  }

  if (!chatSessionScrollMemory.has(sessionKey)) {
    const fallbackState = chatSessionScrollMemory.get(fallbackTaskKey);
    if (fallbackState) {
      touchChatSessionScrollMemoryEntry(sessionKey, {
        ...fallbackState,
        updatedAt: Date.now(),
      });
    }
  }

  chatSessionScrollMemory.delete(fallbackTaskKey);
  return sessionKey;
}

export function readChatSessionScrollMemoryState(
  key: string | null,
): ChatSessionScrollMemoryState | null {
  if (!key) {
    return null;
  }

  const state = chatSessionScrollMemory.get(key);
  return state ? touchChatSessionScrollMemoryEntry(key, state) : null;
}

export function saveChatSessionScrollMemoryState(
  key: string | null,
  state: ChatSessionScrollMemoryState,
): void {
  if (!key) {
    return;
  }

  touchChatSessionScrollMemoryEntry(key, state);
  pruneChatSessionScrollMemory();
}

export function resolveChatSessionScrollRestoreTop(
  state: Pick<ChatSessionScrollMemoryState, "scrollTop">,
  metrics: Pick<HTMLElement, "clientHeight" | "scrollHeight">,
): number {
  const maxScrollTop = Math.max(metrics.scrollHeight - metrics.clientHeight, 0);
  return Math.min(Math.max(state.scrollTop, 0), maxScrollTop);
}

/** 恢复容忍（照 ZCode `SCROLL_MEMORY_RESTORE_TOLERANCE_PX`）。 */
export const SCROLL_MEMORY_RESTORE_TOLERANCE_PX = 1;

/**
 * 恢复是否已「够得着」目标（照 ZCode `canReleasePendingScrollMemoryRestore` 子集）：
 * 当前最大可滚距离已覆盖目标位置，或内容高度已达保存时高度。
 * 未够着时恢复意图保持 pending，不拿临时 clamp 覆盖原始位置（修复4）。
 */
export function canReleasePendingScrollRestore(
  saved: Pick<ChatSessionScrollMemoryState, "scrollTop" | "scrollHeight">,
  metrics: Pick<HTMLElement, "clientHeight" | "scrollHeight">,
): boolean {
  const maxScrollTop = Math.max(metrics.scrollHeight - metrics.clientHeight, 0);
  if (saved.scrollTop <= maxScrollTop + SCROLL_MEMORY_RESTORE_TOLERANCE_PX) return true;
  return metrics.scrollHeight >= saved.scrollHeight;
}

export function clearChatSessionScrollMemoryForTest(): void {
  chatSessionScrollMemory.clear();
}
