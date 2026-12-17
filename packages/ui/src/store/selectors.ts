import type { WorkbenchState } from "./workbenchTypes.js";
import { composerScopeKey } from "../lib/composerDrafts.js";

/**
 * 当前作用域的 composer 草稿。
 *
 * 组件只能用这个 selector 读文本：`composerDrafts` 是按作用域的 map，
 * 直接订阅它会在切任务时拿到别的任务的草稿。
 */
export function selectComposerText(state: WorkbenchState): string {
  const editing = selectQueueEditing(state);
  if (editing) return editing.text;
  const scope = composerScopeKey(state);
  return scope && scope !== state.submittingDraftScope ? state.composerDrafts[scope] ?? "" : "";
}

export function selectQueueEditing(state: WorkbenchState) {
  return state.queueEditing?.sessionId === state.activeSessionId ? state.queueEditing : null;
}
