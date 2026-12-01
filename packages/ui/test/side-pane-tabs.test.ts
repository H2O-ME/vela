import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activateSidePaneTab,
  closeAllSidePaneTabs,
  closeOtherSidePaneTabs,
  closeSidePaneTab,
  moveSidePaneTab,
  openFileInSidePane,
  openSessionInSidePane,
  patchSidePaneTab,
  prependSidePaneTab,
  sessionTabTitle,
  syncSessionSidePaneTabs,
  type FilesSidePaneTab,
  type SessionSidePaneTab,
  type SidePaneTab,
  type SidePaneTabState,
} from "../src/lib/sidePaneTabs.js";

/**
 * 侧边面板 tab 的操作语义。
 *
 * 期望值全部来自 ZCode `lib/workspaceSidePane.ts`：
 * - closeSidePaneTab（:2358）优先接右边、越界取左边；
 * - closeOtherSidePaneTabs（:2390）连被操作的 tab 一起激活；
 * - closeAllSidePaneTabs（:2411）返回 null，由调用方收起面板。
 */

function tab(id: string, kind: SidePaneTab["kind"] = "files"): SidePaneTab {
  if (kind === "files") {
    return {
      id,
      kind: "files",
      title: id,
      openedAt: 0,
      previewRelativePath: null,
    } satisfies FilesSidePaneTab;
  }
  if (kind === "terminal") {
    return { id, kind: "terminal", title: id, openedAt: 0, terminalId: null };
  }
  return { id, kind: "new-tab", title: id, openedAt: 0 };
}

function state(ids: string[], activeTabId: string): SidePaneTabState {
  return { tabs: ids.map((id) => tab(id)), activeTabId };
}

test("关闭非激活 tab 不改 activeTabId", () => {
  const next = closeSidePaneTab(state(["a", "b", "c"], "b"), "a");
  assert.deepEqual(
    next?.tabs.map((entry) => entry.id),
    ["b", "c"],
  );
  assert.equal(next?.activeTabId, "b");
});

test("关闭激活 tab 优先接右边", () => {
  const next = closeSidePaneTab(state(["a", "b", "c"], "b"), "b");
  assert.deepEqual(
    next?.tabs.map((entry) => entry.id),
    ["a", "c"],
  );
  assert.equal(next?.activeTabId, "c");
});

test("关闭最后一个激活 tab 接到左边", () => {
  const next = closeSidePaneTab(state(["a", "b", "c"], "c"), "c");
  assert.equal(next?.activeTabId, "b");
});

test("关到空返回 null（面板收起）", () => {
  assert.equal(closeSidePaneTab(state(["a"], "a"), "a"), null);
  assert.equal(closeAllSidePaneTabs(), null);
});

test("关闭不存在的 tab 是幂等 no-op", () => {
  const current = state(["a"], "a");
  assert.equal(closeSidePaneTab(current, "missing"), current);
});

test("关闭其他：保留并激活被操作的 tab，即使它不是激活项", () => {
  const next = closeOtherSidePaneTabs(state(["a", "b", "c"], "a"), "c");
  assert.deepEqual(
    next?.tabs.map((entry) => entry.id),
    ["c"],
  );
  assert.equal(next?.activeTabId, "c");
});

test("关闭其他在只有一个 tab 时不动", () => {
  const current = state(["a"], "a");
  assert.equal(closeOtherSidePaneTabs(current, "a"), current);
});

test("激活不存在的 tab 不动", () => {
  const current = state(["a"], "a");
  assert.equal(activateSidePaneTab(current, "zzz"), current);
});

test("moveSidePaneTab 越界与同位都是 no-op", () => {
  const current = state(["a", "b", "c"], "a");
  assert.equal(moveSidePaneTab(current, 0, 0), current);
  assert.equal(moveSidePaneTab(current, 0, 9), current);
  assert.equal(moveSidePaneTab(current, -1, 1), current);
});

test("moveSidePaneTab 只改顺序，不改 activeTabId", () => {
  const next = moveSidePaneTab(state(["a", "b", "c"], "b"), 2, 0);
  assert.deepEqual(
    next?.tabs.map((entry) => entry.id),
    ["c", "a", "b"],
  );
  assert.equal(next?.activeTabId, "b");
});

test("prependSidePaneTab 把新 tab 放最前并激活", () => {
  const next = prependSidePaneTab(state(["a"], "a"), tab("z", "terminal"));
  assert.deepEqual(
    next.tabs.map((entry) => entry.id),
    ["z", "a"],
  );
  assert.equal(next.activeTabId, "z");
});

test("patchSidePaneTab 只改目标 tab，未命中返回原引用", () => {
  const current = state(["a", "b"], "a");
  const next = patchSidePaneTab(current, "b", { previewRelativePath: "x.ts" });
  assert.notEqual(next, current);
  assert.equal((next?.tabs[1] as FilesSidePaneTab).previewRelativePath, "x.ts");
  assert.equal(patchSidePaneTab(current, "zzz", {}), current);
});

test("openFileInSidePane 复用已有 files tab 并激活", () => {
  const current = state(["files-tab", "b"], "b");
  const next = openFileInSidePane(current, "src/a.ts", () => "new", "文件");
  assert.equal(next.activeTabId, "files-tab");
  assert.equal(next.tabs.length, 2);
  assert.equal(
    (next.tabs[0] as FilesSidePaneTab).previewRelativePath,
    "src/a.ts",
  );
});

test("openFileInSidePane 没有 files tab 时新建一个", () => {
  // 注意这里必须显式给 terminal kind：state() 默认建 files tab，
  // 用默认值会让"没有 files tab"这个前提不成立。
  const next = openFileInSidePane(
    { tabs: [tab("term", "terminal")], activeTabId: "term" },
    "a.ts",
    () => "fresh",
    "文件",
  );
  assert.equal(next.tabs.length, 2);
  assert.equal(next.activeTabId, "fresh");
  assert.equal((next.tabs[0] as FilesSidePaneTab).kind, "files");
});

test("openSessionInSidePane 同一子会话复用 tab，不重复开", () => {
  const first = openSessionInSidePane(null, "ses_child_1", "find matches", "Explore", () => "t1");
  assert.equal(first.tabs.length, 1);
  assert.equal(first.activeTabId, "t1");
  assert.equal((first.tabs[0] as SessionSidePaneTab).subagentType, "Explore");
  const again = openSessionInSidePane(first, "ses_child_1", "find matches", "Explore", () => "t2");
  // 同一个 child session：仍是一个 tab（激活已有），不新建。
  assert.equal(again.tabs.length, 1);
  assert.equal(again.activeTabId, "t1");
});

test("openSessionInSidePane 不同子会话各开一个 tab，新 tab 在最前且激活", () => {
  const first = openSessionInSidePane(null, "ses_child_1", "a", "Explore", () => "t1");
  const second = openSessionInSidePane(first, "ses_child_2", "b", "general-purpose", () => "t2");
  assert.equal(second.tabs.length, 2);
  assert.equal(second.activeTabId, "t2");
  assert.equal((second.tabs[0] as SessionSidePaneTab).sessionId, "ses_child_2");
  assert.equal((second.tabs[0] as SessionSidePaneTab).subagentType, "general-purpose");
  assert.equal((second.tabs[1] as SessionSidePaneTab).sessionId, "ses_child_1");
});

test("syncSessionSidePaneTabs 回收投影里已消失的子会话 tab", () => {
  // 照 ZCode `syncSubagentSessionSidePaneTabs`：childSessionIds 是权威全集，
  // 不在其中的 session tab 必须删除（否则点进去只剩一句"会话不可用"）。
  const current = openSessionInSidePane(
    openSessionInSidePane(null, "ses_child_1", "a", "Explore", () => "t1"),
    "ses_child_2",
    "b",
    "general-purpose",
    () => "t2",
  );
  const next = syncSessionSidePaneTabs(current, ["ses_child_2"]);
  assert.deepEqual(
    next?.tabs.map((entry) => entry.id),
    ["t2"],
  );
  assert.equal(next?.activeTabId, "t2");
});

test("syncSessionSidePaneTabs 关闭激活 tab 时接前一个非 session tab", () => {
  const current: SidePaneTabState = {
    tabs: [
      openSessionInSidePane(null, "ses_child_1", "a", "Explore", () => "t1").tabs[0]!,
      tab("files"),
    ],
    activeTabId: "t1",
  };
  const next = syncSessionSidePaneTabs(current, []);
  assert.deepEqual(
    next?.tabs.map((entry) => entry.id),
    ["files"],
  );
  assert.equal(next?.activeTabId, "files");
});

test("syncSessionSidePaneTabs 没有可保留 tab 时返回 null（面板收起）", () => {
  const current = openSessionInSidePane(null, "ses_child_1", "a", "Explore", () => "t1");
  assert.equal(syncSessionSidePaneTabs(current, []), null);
});

test("syncSessionSidePaneTabs 无变化时返回原引用", () => {
  const current = openSessionInSidePane(null, "ses_child_1", "a", "Explore", () => "t1");
  assert.equal(syncSessionSidePaneTabs(current, ["ses_child_1"]), current);
});

test("sessionTabTitle 空标题回退通用文案（ZCode getSidePaneTabTitle 同判据）", () => {
  assert.equal(sessionTabTitle("研究ZCode Agent", "子智能体"), "研究ZCode Agent");
  assert.equal(sessionTabTitle("   ", "子智能体"), "子智能体");
  assert.equal(sessionTabTitle(undefined, "子智能体"), "子智能体");
});
