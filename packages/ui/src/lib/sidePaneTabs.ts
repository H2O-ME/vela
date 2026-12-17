/**
 * 侧边面板多标签页 —— 纯函数层。
 *
 * 逐条对齐 ZCode `packages/ui/src/lib/workspaceSidePane.ts` 的
 * `closeSidePaneTab` / `closeOtherSidePaneTabs` / `closeAllSidePaneTabs` /
 * `setActiveSidePaneTab` 语义（:2358-2432）：
 * - 关闭非激活 tab 不动 activeTabId；
 * - 关闭激活 tab 时优先接右边、越界取左边（`Math.min(closingIndex, len-1)`）；
 * - 关到空返回 null，由调用方决定面板是否收起；
 * - 「关闭其他」把被操作的 tab 一并激活——否则内容区会指向一个已被移除的 id。
 *
 * 放在纯函数层而不是 store 里，是为了能直接单测这些边界（ZCode 同样这么拆）。
 */

import type { GitSourceId } from "@vela/shared";

export type SidePaneTabKind = "files" | "terminal" | "new-tab" | "session" | "git" | "background-bash" | "subagent-directory";

export interface GitReviewTarget {
  sourceId: GitSourceId;
  path?: string;
}

export interface GitSidePaneTab extends SidePaneTabBase {
  kind: "git";
  target: GitReviewTarget;
}

export interface BackgroundBashSidePaneTab extends SidePaneTabBase {
  kind: "background-bash";
  sessionId: string;
  workId: string;
}

export interface SubagentDirectorySidePaneTab extends SidePaneTabBase {
  kind: "subagent-directory";
  sessionId: string;
}

export interface SidePaneTabBase {
  id: string;
  kind: SidePaneTabKind;
  /** tab 标题（`文件` / `终端` / `新标签页`）。 */
  title: string;
  openedAt: number;
}

/** 文件管理器 tab：每个 tab 有自己选中的预览文件与目录展开态。 */
export interface FilesSidePaneTab extends SidePaneTabBase {
  kind: "files";
  previewRelativePath: string | null;
  /**
   * diff 快照（ZCode `CodeViewerSource` 的 patch 分支宿主化）：
   * 轮尾变更卡点「审查」时附带 before/after，预览区渲染 diff 而非全文。
   * 普通文件打开时为 null。新建文件 before 为 null（全加行）。
   */
  previewPatch?: { beforeContent: string | null; afterContent: string | null } | null;
}

/** 终端 tab：`terminalId` 由 Host 创建后回填，null 表示尚未创建。 */
export interface TerminalSidePaneTab extends SidePaneTabBase {
  kind: "terminal";
  terminalId: string | null;
}

/** 新标签页启动器（ZCode `NewTabSidePaneTab` 同职责）。 */
export interface NewTabSidePaneTab extends SidePaneTabBase {
  kind: "new-tab";
}

/**
 * 子会话 tab：只读查看 Agent 派生的 child session 时间线。
 *
 * ZCode 的 Agent 行在父对话里只留单行摘要，完整 child timeline 从右侧
 * tab 打开（`renderers/agent.tsx` 的注释：完整 child timeline 统一从右侧
 * tab / 手机抽屉查看）。auxiliary 会话不进任务列表，因此这里是它唯一的
 * 正式入口。只读：不渲染 composer、不允许发送。
 */
export interface SessionSidePaneTab extends SidePaneTabBase {
  kind: "session";
  /** 被查看的子会话 id（`subagent_child`）。 */
  sessionId: string;
  /** 子智能体身份（ZCode `SubagentSessionSidePaneTab.subagentType`）：tab 头像着色用。 */
  subagentType: string;
}

export type SidePaneTab =
  | FilesSidePaneTab
  | TerminalSidePaneTab
  | NewTabSidePaneTab
  | SessionSidePaneTab
  | GitSidePaneTab
  | BackgroundBashSidePaneTab
  | SubagentDirectorySidePaneTab;

/** 打开详情是激活意图。刷新目标时保留标签顺序和同一实例的身份。 */
export function revealSidePaneTab(state: SidePaneTabState | null, tab: SidePaneTab): SidePaneTabState {
  if (!findSidePaneTab(state, tab.id)) return prependSidePaneTab(state, tab);
  return {
    activeTabId: tab.id,
    tabs: state!.tabs.map((item) => item.id === tab.id ? { ...tab, openedAt: item.openedAt } : item),
  };
}

/**
 * 子会话 tab 的展示标题（照 ZCode `getSidePaneTabTitle` 的 subagent-session 分支）：
 * `title?.trim() || 通用「子智能体」`——绝不留空白 tab。
 */
export function sessionTabTitle(tabTitle: string | undefined, fallback: string): string {
  const trimmed = tabTitle?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : fallback;
}

/**
 * 按投影回收子会话 tab（照 ZCode `syncSubagentSessionSidePaneTabs`）。
 *
 * 为什么必须回收：`subagents.childSessionIds` 是本会话**派生过**的 child 全集；
 * 子会话被清理（宿主重启、输出目录回收）后 id 会从投影消失，tab 若继续留着，
 * 用户点进去只能看到一句"会话不可用"。ZCode 同样在投影到达时做这件事。
 *
 * 关闭语义照 ZCode：
 * - 还有其它 kind 的 tab（文件/终端）时激活被删 tab 的**前一个**；
 * - 没有其它 tab 时返回 null（面板收起）；
 * - 被删的不是 active tab 时不动 active。
 */
export function syncSessionSidePaneTabs(
  state: SidePaneTabState | null,
  validChildSessionIds: readonly string[],
  activeSessionId?: string | null,
): SidePaneTabState | null {
  if (!state) return state;
  const valid = new Set(validChildSessionIds);
  const removed = state.tabs.filter((tab) => {
    if (tab.kind === "session") return !valid.has(tab.sessionId);
    if (tab.kind === "subagent-directory" || tab.kind === "background-bash") {
      return activeSessionId !== undefined && tab.sessionId !== activeSessionId;
    }
    return false;
  });
  if (removed.length === 0) return state;
  const removedIds = new Set(removed.map((tab) => tab.id));
  const tabs = state.tabs.filter((tab) => !removedIds.has(tab.id));
  if (tabs.length === 0) return null;
  if (!removedIds.has(state.activeTabId)) return { ...state, tabs };
  const removedIndex = state.tabs.findIndex((tab) => tab.id === state.activeTabId);
  // ZCode 用 `Math.max(0, Math.min(removedIndex - 1, tabs.length - 1))`：
  // 向前找邻位而不是向后，因为用户刚从这个 tab 离开，视线还停在它的左侧。
  const previous = tabs[Math.max(0, Math.min(removedIndex - 1, tabs.length - 1))];
  return { tabs, activeTabId: previous?.id ?? tabs[tabs.length - 1]!.id };
}

/**
 * 从会话 Agent 行打开子会话 tab 的请求（照 ZCode `OpenSubagentSideTabRequest`）。
 * 用单个对象而不是散装位置参数，与 ZCode 保持一致且便于后续加 parentSessionId 等字段。
 */
export interface OpenSubagentSideTabRequest {
  childSessionId: string;
  subagentType: string;
  title?: string;
}

export interface SidePaneTabState {
  tabs: SidePaneTab[];
  activeTabId: string;
}

export function findSidePaneTab(
  state: SidePaneTabState | null,
  tabId: string,
): SidePaneTab | undefined {
  return state?.tabs.find((tab) => tab.id === tabId);
}

export function activateSidePaneTab(
  state: SidePaneTabState | null,
  tabId: string,
): SidePaneTabState | null {
  if (!state || !state.tabs.some((tab) => tab.id === tabId)) return state;
  return { ...state, activeTabId: tabId };
}

/**
 * 关闭一个 tab。空集合返回 null（面板随之收起）。
 *
 * ZCode 的原注释解释了为什么优先接右边：用户关掉当前 tab 后，视线右侧那个
 * 才是"下一个"，跳过它去选左边会让人觉得顺序被打乱。
 */
export function closeSidePaneTab(
  state: SidePaneTabState | null,
  tabId: string,
): SidePaneTabState | null {
  if (!state) return null;
  const closingIndex = state.tabs.findIndex((tab) => tab.id === tabId);
  if (closingIndex < 0) return state;

  const tabs = state.tabs.filter((tab) => tab.id !== tabId);
  if (tabs.length === 0) return null;
  if (state.activeTabId !== tabId)
    return { tabs, activeTabId: state.activeTabId };

  const fallbackIndex = Math.min(closingIndex, tabs.length - 1);
  return { tabs, activeTabId: tabs[fallbackIndex]!.id };
}

/** 关闭其他：保留并激活被操作的那个 tab（ZCode 同语义）。 */
export function closeOtherSidePaneTabs(
  state: SidePaneTabState | null,
  tabId: string,
): SidePaneTabState | null {
  if (!state) return null;
  const target = state.tabs.find((tab) => tab.id === tabId);
  if (!target || state.tabs.length <= 1) return state;
  return { tabs: [target], activeTabId: target.id };
}

/** 关闭全部：返回 null，面板收起。 */
export function closeAllSidePaneTabs(): null {
  return null;
}

/** 横向拖拽排序：把 fromIndex 的 tab 移到 toIndex。 */
export function moveSidePaneTab(
  state: SidePaneTabState | null,
  fromIndex: number,
  toIndex: number,
): SidePaneTabState | null {
  if (!state) return state;
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= state.tabs.length ||
    toIndex >= state.tabs.length ||
    fromIndex === toIndex
  ) {
    return state;
  }
  const tabs = [...state.tabs];
  const [moved] = tabs.splice(fromIndex, 1);
  if (!moved) return state;
  tabs.splice(toIndex, 0, moved);
  return { tabs, activeTabId: state.activeTabId };
}

/**
 * 新 tab 插到最前面并激活（ZCode `addTab` 对 workspace 的做法：
 * 新打开的项目出现在列表顶部，而不是滚到末尾去找）。
 */
export function prependSidePaneTab(
  state: SidePaneTabState | null,
  tab: SidePaneTab,
): SidePaneTabState {
  return {
    tabs: [tab, ...(state?.tabs ?? [])],
    activeTabId: tab.id,
  };
}

/** 更新一个 tab 的局部字段（预览路径、terminalId 等）。 */
export function patchSidePaneTab<T extends SidePaneTab>(
  state: SidePaneTabState | null,
  tabId: string,
  patch: Partial<T>,
): SidePaneTabState | null {
  if (!state) return state;
  let changed = false;
  const tabs = state.tabs.map((tab) => {
    if (tab.id !== tabId) return tab;
    changed = true;
    return { ...tab, ...patch } as SidePaneTab;
  });
  return changed ? { ...state, tabs } : state;
}

/**
 * 打开一个子会话 tab：同一 child session 已有 tab 就激活它，不重复开。
 * （ZCode 的 agent side pane 同样按会话复用。）
 */
export function openSessionInSidePane(
  state: SidePaneTabState | null,
  sessionId: string,
  title: string,
  subagentType: string,
  createId: () => string,
): SidePaneTabState {
  const existing = state?.tabs.find(
    (tab): tab is SessionSidePaneTab =>
      tab.kind === "session" && tab.sessionId === sessionId,
  );
  if (existing) {
    return revealSidePaneTab(state, { ...existing, title, subagentType });
  }
  const tab: SessionSidePaneTab = {
    id: createId(),
    kind: "session",
    title,
    openedAt: Date.now(),
    sessionId,
    subagentType,
  };
  return prependSidePaneTab(state, tab);
}

/** 让某个文件在「文件」tab 里打开：已有 files tab 就复用，否则新建一个。 */
export function openFileInSidePane(
  state: SidePaneTabState | null,
  relativePath: string,
  createId: () => string,
  title: string,
  previewPatch?: { beforeContent: string | null; afterContent: string | null } | null,
): SidePaneTabState {
  const existing = state?.tabs.find((tab) => tab.kind === "files");
  if (existing) {
    return (
      patchSidePaneTab<FilesSidePaneTab>(
        activateSidePaneTab(state, existing.id),
        existing.id,
        {
          previewRelativePath: relativePath,
          previewPatch: previewPatch ?? null,
        },
      ) ?? { tabs: [existing], activeTabId: existing.id }
    );
  }
  const tab: FilesSidePaneTab = {
    id: createId(),
    kind: "files",
    title,
    openedAt: Date.now(),
    previewRelativePath: relativePath,
    ...(previewPatch ? { previewPatch } : {}),
  };
  return prependSidePaneTab(state, tab);
}
