import { useCallback, useEffect, useRef, useState } from "react";
import type { SubagentProjectionState } from "@vela/shared";
import { t } from "../i18n/messages.js";
import {
  activateSidePaneTab,
  closeAllSidePaneTabs,
  closeOtherSidePaneTabs,
  closeSidePaneTab,
  openFileInSidePane,
  openSessionInSidePane,
  patchSidePaneTab,
  revealSidePaneTab,
  type GitReviewTarget,
  syncSessionSidePaneTabs,
  type FilesSidePaneTab,
  type SidePaneTab,
  type SidePaneTabState,
} from "../lib/sidePaneTabs.js";

/**
 * 侧边面板多标签页的状态与动作。
 *
 * 从 `Workbench` 拆出（对齐 ZCode 把 side pane 状态放 `useAppPanels` 的做法），
 * 也让 Workbench 保持在 600 行上限内。状态所有者仍是这一个 hook：
 * ZCode 按 workspace 记忆并持久化 side pane 状态，Vela 单窗口单项目，
 * 切换项目直接丢弃（旧项目的相对路径与终端 cwd 不能带过去）。
 */
export function useSidePaneTabs(
  activeProjectId: string | null,
  /** 当前会话的子智能体投影；用它回收失效的子会话 tab（ZCode 同职责）。 */
  subagents?: SubagentProjectionState,
  activeSessionId?: string | null,
) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<SidePaneTabState | null>(null);
  const nextIdRef = useRef(1);

  function createId(): string {
    return `side-tab-${nextIdRef.current++}`;
  }

  // 换项目整体清空：每个 tab 都绑定了当前 workspace。
  useEffect(() => {
    setOpen(false);
    setState(null);
  }, [activeProjectId]);

  /**
   * 按投影回收子会话 tab（ZCode `syncSubagentSessionSidePaneTabs` 同语义）。
   *
   * 只在投影 revision 推进时比对：没有子代理活动时不产生额外计算。
   * 关到空时面板一并收起，避免留下一个空壳侧栏。
   */
  useEffect(() => {
    if (!subagents) return;
    setState((current) => {
      const next = syncSessionSidePaneTabs(current, subagents.childSessionIds, activeSessionId);
      if (next === current) return current;
      if (!next) setOpen(false);
      return next;
    });
  }, [activeSessionId, subagents?.revision, subagents?.childSessionIds]);

  /** 顶栏开关：没有 tab 时先建一个 files tab，再切换显隐。 */
  const toggle = useCallback(() => {
    setState((current) => {
      if (current && current.tabs.length > 0) return current;
      const id = createId();
      const tab: FilesSidePaneTab = {
        id,
        kind: "files",
        title: t("fileManager.title"),
        openedAt: Date.now(),
        previewRelativePath: null,
      };
      return { tabs: [tab], activeTabId: id };
    });
    setOpen((value) => !value);
  }, []);

  /**
   * 消息区「打开这个文件」：复用/新建 files tab 并展开面板。
   * `previewPatch` 给定时预览区渲染 diff（轮尾变更卡「审查」），
   * 缺席时渲染全文（文件树 / Git 胶囊）。
   */
  const openFile = useCallback(
    (
      relativePath: string,
      previewPatch?: { beforeContent: string | null; afterContent: string | null } | null,
    ) => {
      const id = createId();
      setState((current) =>
        openFileInSidePane(
          current,
          relativePath,
          () => id,
          t("fileManager.title"),
          previewPatch ?? null,
        ),
      );
      setOpen(true);
    },
    [],
  );

  /**
   * Agent/Task 行「在侧边面板查看」：按会话复用 tab 并展开面板。
   * 与 openFile 同形（ZCode 的 agent side pane 也从消息区打开）。
   */
  const openSession = useCallback(
    (sessionId: string, title: string, subagentType: string) => {
      const id = createId();
      setState((current) =>
        openSessionInSidePane(current, sessionId, title, subagentType, () => id),
      );
      setOpen(true);
    },
    [],
  );

  const reveal = useCallback((tab: SidePaneTab) => {
    setState((current) => revealSidePaneTab(current, tab));
    setOpen(true);
  }, []);

  const openGitReview = useCallback((target: GitReviewTarget) => {
    reveal({ id: "git", kind: "git", title: t("git.review"), openedAt: Date.now(), target });
  }, [reveal]);

  const openBackgroundBash = useCallback((sessionId: string, workId: string, title: string) => {
    reveal({ id: `bash-output:${sessionId}:${workId}`, kind: "background-bash", sessionId, workId, title, openedAt: Date.now() });
  }, [reveal]);

  const openSubagentDirectory = useCallback((sessionId: string) => {
    reveal({ id: `subagents:${sessionId}`, kind: "subagent-directory", sessionId, title: t("chat.statusPanel.allAgents"), openedAt: Date.now() });
  }, [reveal]);

  const activate = useCallback((tabId: string) => {
    setState((current) => activateSidePaneTab(current, tabId));
  }, []);

  const close = useCallback((tabId: string) => {
    setState((current) => {
      const next = closeSidePaneTab(current, tabId);
      // 全部 tab 关掉时面板一并收起（ZCode closeAllSidePaneTabs 返回 null，
      // 由调用方收起面板）。
      if (!next) setOpen(false);
      return next;
    });
  }, []);

  const closeOthers = useCallback((tabId: string) => {
    setState((current) => closeOtherSidePaneTabs(current, tabId));
  }, []);

  const closeAll = useCallback(() => {
    setState(closeAllSidePaneTabs());
    setOpen(false);
  }, []);

  const patchActiveFilesTab = useCallback(
    (patch: Partial<FilesSidePaneTab>) => {
      setState((current) => {
        const active =
          current?.tabs.find((tab) => tab.id === current.activeTabId) ??
          current?.tabs[0];
        if (!current || !active || active.kind !== "files") return current;
        return patchSidePaneTab<FilesSidePaneTab>(current, active.id, patch);
      });
    },
    [],
  );

  /** 启动器选完就替换掉 new-tab，避免留下空壳。 */
  const openFromLauncher = useCallback((kind: "files" | "terminal") => {
    setState((current) => {
      const rest = (current?.tabs ?? []).filter(
        (tab) => tab.kind !== "new-tab",
      );
      const existing =
        kind === "files"
          ? rest.find((tab): tab is FilesSidePaneTab => tab.kind === "files")
          : undefined;
      if (existing) {
        return { tabs: rest, activeTabId: existing.id };
      }
      const id = createId();
      const tab: SidePaneTab =
        kind === "files"
          ? {
              id,
              kind: "files",
              title: t("fileManager.title"),
              openedAt: Date.now(),
              previewRelativePath: null,
            }
          : {
              id,
              kind: "terminal",
              title: t("terminal.title"),
              openedAt: Date.now(),
              terminalId: null,
            };
      return { tabs: [tab, ...rest], activeTabId: id };
    });
  }, []);

  const openLauncher = useCallback(() => {
    setState((current) => {
      const id = createId();
      const tab: SidePaneTab = {
        id,
        kind: "new-tab",
        title: t("sidePane.newTab"),
        openedAt: Date.now(),
      };
      return { tabs: [tab, ...(current?.tabs ?? [])], activeTabId: id };
    });
  }, []);

  return {
    open,
    setOpen,
    state,
    toggle,
    openFile,
    openSession,
    openGitReview,
    openSubagentDirectory,
    openBackgroundBash,
    activate,
    close,
    closeOthers,
    closeAll,
    openFromLauncher,
    openLauncher,
    patchActiveFilesTab,
  };
}
