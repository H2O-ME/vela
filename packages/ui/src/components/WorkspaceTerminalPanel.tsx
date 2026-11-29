import { Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "../lib/cn.js";
import { t } from "../i18n/messages.js";
import { Button } from "./ui/button.js";
import { TerminalSessionView } from "../terminal/TerminalSessionView.js";
import { TerminalTabTrigger } from "../terminal/TerminalTabTrigger.js";
import {
  closeTerminalSession,
  createTerminalSession,
  createWorkspaceTerminalState,
  ensureWorkspaceTerminalState,
  exitTerminalSession,
  formatTerminalTabTitle,
  getNextTerminalSessionIndex,
  getTerminalSessionCloseAction,
  type TerminalPanelState,
} from "../terminal/terminalPanelState.js";

/**
 * 终端面板（照 ZCode `Terminal.tsx` 的多 tab 结构逐字移植，
 * 从 Workbench 拆出）。
 *
 * - 会话按 workspace（项目根路径）隔离保活：面板收起只隐藏不卸载，
 *   PTY 与滚动缓冲保留；tab 上的关闭钮删除对应 session，最后一个
 *   session 被删时收起面板（close-panel 延迟到提交后执行）。
 * - PTY exit 自动删 tab；唯一 tab 退出时同样收起面板。
 * - 偏离 ZCode：没有 workspace tab 条与 openWorkspaceKeys 回收——
 *   Vela 单窗口只显示一个项目，切换项目时旧 workspace 的会话整体
 *   释放（组件卸载即 dispose PTY），资源有界。
 */
export function WorkspaceTerminalPanel({
  projectRootPath,
  open,
  onClose,
}: {
  projectRootPath: string;
  open: boolean;
  onClose(): void;
}) {
  const workspaceKey = projectRootPath;
  const [panelState, setPanelState] = useState<TerminalPanelState>(() => {
    const { session, workspace } = createWorkspaceTerminalState({
      workspaceKey,
      cwd: projectRootPath,
    });
    return {
      sessions: { [session.id]: session },
      workspaces: { [workspaceKey]: workspace },
    };
  });
  const closePanelAfterSessionRemovalWorkspaceRef = useRef<string | null>(null);

  useEffect(() => {
    // Vela 偏离（见文件头）：换项目 = 旧 workspace 会话整体释放。
    // 未被保留的 workspace 的 session 组件卸载，其 effect cleanup dispose PTY。
    setPanelState((current) => {
      const keptWorkspace = current.workspaces[workspaceKey];
      const keptSessionIds = keptWorkspace?.sessionIds ?? [];
      const nextSessions: TerminalPanelState["sessions"] = {};
      for (const sessionId of keptSessionIds) {
        const session = current.sessions[sessionId];
        if (session) nextSessions[sessionId] = session;
      }
      const hasLiveSession = keptSessionIds.some(
        (sessionId) => nextSessions[sessionId],
      );
      if (
        hasLiveSession &&
        Object.keys(nextSessions).length ===
          Object.keys(current.sessions).length
      ) {
        return current;
      }
      if (!hasLiveSession) {
        return ensureWorkspaceTerminalState(
          { sessions: nextSessions, workspaces: {} },
          { workspaceKey, cwd: projectRootPath },
        );
      }
      return {
        sessions: nextSessions,
        workspaces: { [workspaceKey]: keptWorkspace! },
      };
    });
  }, [workspaceKey, projectRootPath]);

  useEffect(() => {
    const removedWorkspaceKey =
      closePanelAfterSessionRemovalWorkspaceRef.current;
    if (!removedWorkspaceKey) {
      return;
    }

    closePanelAfterSessionRemovalWorkspaceRef.current = null;
    if (removedWorkspaceKey === workspaceKey) {
      onClose();
    }
  }, [onClose, panelState, workspaceKey]);

  const handleShellLabelChange = (
    sessionId: string,
    shellLabel: string | null,
  ) => {
    setPanelState((current) => {
      const session = current.sessions[sessionId];
      if (!session || session.shellLabel === shellLabel) {
        return current;
      }

      return {
        ...current,
        sessions: {
          ...current.sessions,
          [sessionId]: {
            ...session,
            shellLabel,
          },
        },
      };
    });
  };

  const handleCreateSession = () => {
    setPanelState((current) => {
      const ensured = ensureWorkspaceTerminalState(current, {
        workspaceKey,
        cwd: projectRootPath,
      });
      const workspace = ensured.workspaces[workspaceKey];
      if (!workspace) {
        return ensured;
      }

      const session = createTerminalSession({
        workspaceKey,
        cwd: projectRootPath,
        index: getNextTerminalSessionIndex(ensured, workspaceKey),
      });

      return {
        sessions: {
          ...ensured.sessions,
          [session.id]: session,
        },
        workspaces: {
          ...ensured.workspaces,
          [workspaceKey]: {
            sessionIds: [...workspace.sessionIds, session.id],
            activeSessionId: session.id,
          },
        },
      };
    });
  };

  const handleCloseSession = (sessionId: string) => {
    setPanelState((current) => {
      const session = current.sessions[sessionId];
      const closeAction = getTerminalSessionCloseAction(current, sessionId);
      const next = closeTerminalSession(current, sessionId);
      if (!session || closeAction === "none" || next === current) {
        return current;
      }

      // Bug 原因（ZCode 同款）：单 tab 的关闭按钮过去只收起保活面板，没有删除
      // descriptor，会话组件因此不卸载，Windows PTY 也不会执行 dispose。
      // 先删除唯一状态源中的 session，提交后再收起面板，让会话组件统一负责资源回收。
      if (closeAction === "close-panel") {
        closePanelAfterSessionRemovalWorkspaceRef.current =
          session.workspaceKey;
      }
      return next;
    });
  };

  const handleSessionExit = (sessionId: string, exitCode: number) => {
    setPanelState((current) => {
      const exitedWorkspaceKey = current.sessions[sessionId]?.workspaceKey;
      const result = exitTerminalSession(current, sessionId, workspaceKey);
      if (result.action === "none") {
        return current;
      }

      // 不能只在 xterm 中写"进程已退出"、让 descriptor 留在 tab registry。
      // PTY exit 是 session 生命周期终点，必须同步删除 tab；只有当前
      // workspace 的最后一个 tab 才关闭面板。
      if (result.action === "close-panel") {
        closePanelAfterSessionRemovalWorkspaceRef.current =
          exitedWorkspaceKey ?? null;
      }
      return result.state;
    });
    void exitCode;
  };

  const handleActivateSession = (sessionId: string) => {
    setPanelState((current) => {
      const session = current.sessions[sessionId];
      if (!session) {
        return current;
      }

      const workspace = current.workspaces[session.workspaceKey];
      if (!workspace || workspace.activeSessionId === sessionId) {
        return current;
      }

      return {
        ...current,
        workspaces: {
          ...current.workspaces,
          [session.workspaceKey]: {
            ...workspace,
            activeSessionId: sessionId,
          },
        },
      };
    });
  };

  const workspace = panelState.workspaces[workspaceKey];
  const currentSessions =
    workspace?.sessionIds
      .map((sessionId) => panelState.sessions[sessionId])
      .filter((session): session is NonNullable<typeof session> =>
        Boolean(session),
      ) ?? [];
  const activeSession =
    currentSessions.find(
      (session) => session.id === workspace?.activeSessionId,
    ) ??
    currentSessions[0] ??
    null;

  const tabTitleFor = (session: { cwd?: string; index: number }): string => {
    const projectName = getPathLeaf(session.cwd ?? "") || t("terminal.title");
    return formatTerminalTabTitle(projectName, session.index);
  };

  // 关闭面板只收起 UI，不 dispose tab；tab 上的关闭按钮始终删除对应 session。
  return (
    // 外框照 ZCode `AnimatedTerminalPanel` 的 frame：rounded + border +
    // bg-background，面板内部 section 不再自带圆角边框。
    <div
      className={cn(
        "h-full overflow-hidden rounded-[var(--workspace-panel-radius)] border-[0.5px] border-[var(--color-border)] bg-[var(--color-background)] animate-in fade-in-0 slide-in-from-bottom-1 duration-150 motion-reduce:animate-none",
        // 收起只是隐藏，不卸载：PTY 与滚动缓冲都保留。
        !open && "hidden",
      )}
    >
      <section className="flex h-full min-h-0 flex-col gap-2 overflow-hidden bg-[var(--color-background)] p-3 pb-2">
        <div className="flex h-full min-h-0 flex-col gap-2">
          <div className="flex shrink-0 items-center gap-2">
            <div className="flex min-w-0 shrink-0 items-center gap-2">
              <div className="truncate text-ui-base font-medium text-[var(--color-foreground)]">
                {t("terminal.title")}
              </div>
              {activeSession?.shellLabel ? (
                <div className="shrink-0 text-ui-base text-[var(--color-foreground-subtle)]">
                  {activeSession.shellLabel}
                </div>
              ) : null}
            </div>

            <div className="min-w-0 flex-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              <div
                role="tablist"
                aria-label={t("terminal.title")}
                className="flex h-7 w-max justify-start gap-1 rounded-none bg-transparent p-0"
              >
                {currentSessions.map((session) => {
                  const title = tabTitleFor(session);
                  return (
                    <TerminalTabTrigger
                      key={session.id}
                      session={session}
                      title={title}
                      closeLabel={t("terminal.closeTab", { title })}
                      isActive={session.id === activeSession?.id}
                      onActivate={handleActivateSession}
                      onClose={handleCloseSession}
                    />
                  );
                })}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                size="icon-md"
                variant="ghost"
                onClick={handleCreateSession}
                title={t("terminal.new")}
                aria-label={t("terminal.new")}
              >
                <Plus className="size-4" />
              </Button>
              <Button
                type="button"
                size="icon-md"
                variant="ghost"
                onClick={onClose}
                title={t("terminal.close")}
                aria-label={t("terminal.close")}
              >
                <X className="size-4" />
              </Button>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-hidden">
            {currentSessions.map((session) => (
              // 会话保持挂载（收 tab 只隐藏）：xterm 缓冲与 PTY 都保留。
              <div
                key={session.id}
                className={cn(
                  "h-full min-h-0",
                  session.id !== activeSession?.id && "hidden",
                )}
              >
                <TerminalSessionView
                  sessionId={session.id}
                  rootPath={session.cwd ?? projectRootPath}
                  isVisible={open && session.id === activeSession?.id}
                  onShellLabelChange={handleShellLabelChange}
                  onExit={handleSessionExit}
                />
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}

/** ZCode `lib/path.ts` 的 getPathLeaf 最小版：取路径末段，容忍两种分隔符。 */
function getPathLeaf(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const leaf = trimmed.split(/[\\/]/).at(-1) ?? "";
  return leaf;
}
