import type { MessageId } from "../i18n/messages.js";

/**
 * composer placeholder 分档（照 ZCode `lib/chatPlaceholder.ts`）：
 * - 处理中（可停止）→ 排队文案：运行中再输入是入队，不是发送；
 * - 无历史 → 新任务文案；有历史 → 追问文案。
 */
export type ChatPlaceholderMessageId = Extract<
  MessageId,
  "chat.placeholder.newTask" | "chat.placeholder.followUpAsk" | "chat.placeholder.followUpQueue"
>;

export function resolveChatPlaceholderKey(options: {
  hasHistoryMessages: boolean;
  isTaskProcessing: boolean;
}): ChatPlaceholderMessageId {
  const { hasHistoryMessages, isTaskProcessing } = options;
  if (isTaskProcessing) return "chat.placeholder.followUpQueue";
  if (!hasHistoryMessages) return "chat.placeholder.newTask";
  return "chat.placeholder.followUpAsk";
}
