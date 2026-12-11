import type { ServiceAccess } from "@vela/client";
import {
  cancelPendingComposerDrafts,
  composerScopeKey,
  writeComposerDrafts,
} from "../lib/composerDrafts.js";
import { describeError } from "../lib/errors.js";
import { submitQueueEdit } from "./queueActions.js";
import { selectQueueEditing } from "./selectors.js";
import type { WorkbenchActions, WorkbenchState } from "./workbenchTypes.js";

/**
 * 发送动作（ZCode `sendText` 的客户端一侧）。
 *
 * 从 workbench 拆出：只负责"提交输入"这一条链路 —— 队列编辑态原地替换、
 * 草稿页首次提交时建会话、成功后才按发送时作用域清草稿。状态所有权仍在
 * Host；这里只表达意图并返回是否被接受。拆分仅因 workbench.ts 触到 600 行上限，
 * 行为与事件顺序未变。
 */

type Get = () => WorkbenchState & WorkbenchActions;
type Set = (partial: Partial<WorkbenchState & WorkbenchActions>) => void;

type SendOptions = Parameters<WorkbenchActions["sendMessage"]>[1];

/**
 * 草稿页首发时草稿只在发送成功后才清空；返回前的第二次 Enter 会重走
 * 「建会话 + 发送」。模块级闸门挡住这段窗口，避免一次输入生成两条任务。
 */
let sendInFlight = false;

export async function sendMessageAction(
  set: Set,
  get: Get,
  requireServices: () => ServiceAccess,
  text: string,
  options?: SendOptions,
): Promise<boolean> {
  const services = requireServices();
  // 运行中不再拦截：Host 按 inputRouting 入队，turn 结束后自动续跑（ZCode 同语义）。
  // 附件可以脱离文本独立发送（ZCode 同款），因此空文本 + 附件也算有效输入。
  if ((text.trim().length === 0 && (options?.attachments?.length ?? 0) === 0) || sendInFlight) {
    return false;
  }

  // 草稿按发送时所在作用域清空：草稿页首发会换 activeSessionId，事后清会清错框。
  const sourceScope = composerScopeKey(get());
  const submittedDraft = sourceScope ? get().composerDrafts[sourceScope] : undefined;

  // 闸门覆盖 createSession：两次快速 Enter 都看到无会话时会各建一条。
  sendInFlight = true;
  try {
    if (selectQueueEditing(get())) return await submitQueueEdit(set, get, requireServices, text);
    // ZCode 草稿页不要求先建任务，首次提交才落任务。Vela 的会话即任务载体：
    // 没有活跃会话时先 createSession 并等待选中，再发送这条首条消息。
    let sessionId = get().activeSessionId;
    if (!sessionId) {
      sessionId = await get().createSession();
      // 无项目 / 模型不可用 / 建会话失败：createSession 已写入具体错误。
      if (!sessionId) return false;
    }

    await services.agentService.send({
      sessionId,
      text,
      ...(options?.requestedDelivery ? { requestedDelivery: options.requestedDelivery } : {}),
      ...(options?.attachments && options.attachments.length > 0
        ? { attachments: options.attachments }
        : {}),
    });
    if (sourceScope && get().composerDrafts[sourceScope] === submittedDraft) {
      const drafts = { ...get().composerDrafts };
      delete drafts[sourceScope];
      // 先取消防抖窗口里 pending 的旧草稿落盘，再同步写删除结果：
      // 否则 350ms 后 flush 会把已发送文本复活回草稿。
      cancelPendingComposerDrafts();
      writeComposerDrafts(drafts);
      set({ composerDrafts: drafts });
    }
    return true;
  } catch (error) {
    set({ errorMessage: describeError(error) });
    return false;
  } finally {
    sendInFlight = false;
  }
}
