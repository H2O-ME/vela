/**
 * 终端面板状态机（照 ZCode `terminal/terminalPanelState.ts` 逐字移植）。
 *
 * 终端会话按 workspace（项目根路径）隔离保存：切换项目时只切换可见 tab，
 * 不卸载旧 workspace 的 xterm/PTY（由 TerminalSessionView 统一持有，
 * 卸载即释放）。PTY exit 会删除最后一个 session；面板下次重新打开时
 * 再懒创建新终端。
 *
 * 偏离：ZCode 的 descriptor 持有 `services: IServiceAccessor`，PTY 由
 * TerminalSession 自建；Vela 的会话组件通过 `useVelaServices()` 取服务，
 * descriptor 不携带服务引用。
 */

export interface TerminalSessionDescriptor {
  id: string;
  workspaceKey: string;
  cwd?: string;
  index: number;
  shellLabel: string | null;
}

export interface TerminalWorkspaceState {
  sessionIds: string[];
  activeSessionId: string;
}

export interface TerminalPanelState {
  sessions: Record<string, TerminalSessionDescriptor>;
  workspaces: Record<string, TerminalWorkspaceState>;
}

export function createTerminalSession(params: {
  workspaceKey: string;
  cwd?: string;
  index: number;
}): TerminalSessionDescriptor {
  return {
    id: createSessionId(),
    workspaceKey: params.workspaceKey,
    cwd: params.cwd,
    index: params.index,
    shellLabel: null,
  };
}

export function createWorkspaceTerminalState(params: {
  workspaceKey: string;
  cwd?: string;
}): {
  session: TerminalSessionDescriptor;
  workspace: TerminalWorkspaceState;
} {
  const session = createTerminalSession({
    workspaceKey: params.workspaceKey,
    cwd: params.cwd,
    index: 1,
  });

  return {
    session,
    workspace: {
      sessionIds: [session.id],
      activeSessionId: session.id,
    },
  };
}

export function getNextTerminalSessionIndex(
  state: TerminalPanelState,
  workspaceKey: string,
): number {
  const workspace = state.workspaces[workspaceKey];
  const usedIndices = new Set(
    workspace?.sessionIds
      .map((sessionId) => state.sessions[sessionId]?.index)
      .filter((index): index is number => typeof index === "number") ?? [],
  );

  // 把 nextIndex 作为只增不减的派生状态保存，会让关闭编号 2 后再新建错误地得到 3。
  // 编号事实已经存在于 session descriptor 中，创建时从现存 session 推导最小空位，避免两份状态漂移。
  for (let index = 1; ; index += 1) {
    if (!usedIndices.has(index)) {
      return index;
    }
  }
}

export function formatTerminalTabTitle(
  projectName: string,
  index: number,
): string {
  return index === 1 ? projectName : `${projectName} ${index}`;
}

export type TerminalSessionCloseAction =
  | "none"
  | "close-panel"
  | "close-session";

export interface TerminalSessionExitResult {
  state: TerminalPanelState;
  action: TerminalSessionCloseAction;
}

export function getTerminalSessionCloseAction(
  state: TerminalPanelState,
  sessionId: string,
): TerminalSessionCloseAction {
  const session = state.sessions[sessionId];
  const workspace = session
    ? state.workspaces[session.workspaceKey]
    : undefined;
  if (!session || !workspace?.sessionIds.includes(sessionId)) {
    return "none";
  }

  return workspace.sessionIds.length === 1 ? "close-panel" : "close-session";
}

export function closeTerminalSession(
  state: TerminalPanelState,
  sessionId: string,
): TerminalPanelState {
  if (getTerminalSessionCloseAction(state, sessionId) === "none") {
    return state;
  }

  const session = state.sessions[sessionId];
  const workspace = session
    ? state.workspaces[session.workspaceKey]
    : undefined;
  if (!session || !workspace) {
    return state;
  }

  const closingIndex = workspace.sessionIds.indexOf(sessionId);
  const nextSessionIds = workspace.sessionIds.filter((id) => id !== sessionId);
  const fallbackSessionId =
    nextSessionIds[Math.max(0, closingIndex - 1)] ?? nextSessionIds[0];
  const { [sessionId]: _closedSession, ...nextSessions } = state.sessions;
  if (!fallbackSessionId) {
    const { [session.workspaceKey]: _closedWorkspace, ...nextWorkspaces } =
      state.workspaces;
    return {
      sessions: nextSessions,
      workspaces: nextWorkspaces,
    };
  }

  return {
    sessions: nextSessions,
    workspaces: {
      ...state.workspaces,
      [session.workspaceKey]: {
        sessionIds: nextSessionIds,
        activeSessionId:
          workspace.activeSessionId === sessionId
            ? fallbackSessionId
            : workspace.activeSessionId,
      },
    },
  };
}

export function exitTerminalSession(
  state: TerminalPanelState,
  sessionId: string,
  activeWorkspaceKey: string,
): TerminalSessionExitResult {
  const session = state.sessions[sessionId];
  const workspace = session
    ? state.workspaces[session.workspaceKey]
    : undefined;
  if (!session || !workspace?.sessionIds.includes(sessionId)) {
    return { state, action: "none" };
  }

  if (workspace.sessionIds.length > 1) {
    return {
      state: closeTerminalSession(state, sessionId),
      action: "close-session",
    };
  }

  const action =
    session.workspaceKey === activeWorkspaceKey
      ? "close-panel"
      : "close-session";
  return {
    state: closeTerminalSession(state, sessionId),
    action,
  };
}

export function ensureWorkspaceTerminalState(
  state: TerminalPanelState,
  params: {
    workspaceKey: string;
    cwd?: string;
  },
): TerminalPanelState {
  const existingWorkspace = state.workspaces[params.workspaceKey];
  if (
    existingWorkspace?.sessionIds.some((sessionId) => state.sessions[sessionId])
  ) {
    return state;
  }

  const { session, workspace } = createWorkspaceTerminalState(params);
  return {
    sessions: {
      ...state.sessions,
      [session.id]: session,
    },
    workspaces: {
      ...state.workspaces,
      [params.workspaceKey]: workspace,
    },
  };
}

function createSessionId(): string {
  return `term_tab_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
}
