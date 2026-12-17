import type { ServiceAccess } from "@vela/client";
import { composerScopeKey, scheduleComposerDraftsPersist } from "../lib/composerDrafts.js";
import { describeError } from "../lib/errors.js";
import { submitQueueEdit } from "./queueActions.js";
import { selectQueueEditing } from "./selectors.js";
import type { WorkbenchActions, WorkbenchState } from "./workbenchTypes.js";

type Get = () => WorkbenchState & WorkbenchActions;
type Set = (partial: Partial<WorkbenchState & WorkbenchActions>) => void;
type SendOptions = Parameters<WorkbenchActions["sendMessage"]>[1];

// 覆盖建会话和提交两段，防止按住 Enter 创建重复任务。
let sendInFlight = false;

/** ZCode 的提交事务。先清编辑器显示，接纳后再清对应草稿，失败时让原文重新可见。 */
export async function sendMessageAction(
  set: Set,
  get: Get,
  requireServices: () => ServiceAccess,
  text: string,
  options?: SendOptions,
): Promise<boolean> {
  if ((!text.trim() && !options?.attachments?.length) || sendInFlight) return false;
  const source = get();
  const scope = composerScopeKey(source);
  const draft = scope ? source.composerDrafts[scope] : undefined;
  let sessionId = source.activeSessionId;
  sendInFlight = true;
  try {
    if (selectQueueEditing(source)) return await submitQueueEdit(set, get, requireServices, text);
    const services = requireServices();
    if (scope && draft && draft.trim() === text.trim()) set({ submittingDraftScope: scope });
    if (!sessionId) {
      sessionId = await get().createSession();
      if (!sessionId || get().activeSessionId !== sessionId) return false;
    } else if (!await source.waitForModelSelection(sessionId) || get().activeSessionId !== sessionId) {
      return false;
    }
    const modelSelection = get().sessions.find((s) => s.id === sessionId)?.model;
    const result = await services.agentService.send({
      sessionId, text,
      ...(modelSelection ? { modelSelection } : {}),
      ...(options?.requestedDelivery ? { requestedDelivery: options.requestedDelivery } : {}),
      ...(options?.attachments?.length ? { attachments: options.attachments } : {}),
    });
    // 同一作用域中哪怕重新输入了相同的内容，也属于下一条草稿。
    if (scope && get().submittingDraftScope === scope) {
      const drafts = { ...get().composerDrafts };
      delete drafts[scope];
      scheduleComposerDraftsPersist(drafts);
      set({ composerDrafts: drafts, submittingDraftScope: null });
    }
    if (get().activeSessionId === sessionId && result) options?.onCommandResult?.(result);
    return true;
  } catch (error) {
    const state = get();
    const destination = composerScopeKey(state);
    // 首发晋升后发送失败，在新会话内恢复。已有新输入时保留原项目草稿。
    if (draft && scope && state.submittingDraftScope === scope && !source.activeSessionId && sessionId &&
        state.activeSessionId === sessionId && destination && !state.composerDrafts[destination]) {
      const drafts = { ...state.composerDrafts, [destination]: draft };
      delete drafts[scope];
      scheduleComposerDraftsPersist(drafts);
      set({ composerDrafts: drafts, submittingDraftScope: null });
    }
    set({ errorMessage: describeError(error) });
    return false;
  } finally {
    if (scope && get().submittingDraftScope === scope) set({ submittingDraftScope: null });
    sendInFlight = false;
  }
}
