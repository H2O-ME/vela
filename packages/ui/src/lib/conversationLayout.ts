const CONVERSATION_DRAFT_CONTENT_WIDTH_CLASS_NAME = "w-full max-w-[clamp(42rem,80cqw,56rem)]";
export const CONVERSATION_CONTENT_WIDTH_CLASS_NAME = "w-full max-w-6xl";

/** 同 ZCode v4/conversationLayout，时间线和底部输入区按同一种布局取宽度。 */
export function getConversationContentWidthClassName({ centeredEmptyLayout }: { centeredEmptyLayout: boolean }) {
  return centeredEmptyLayout ? CONVERSATION_DRAFT_CONTENT_WIDTH_CLASS_NAME : CONVERSATION_CONTENT_WIDTH_CLASS_NAME;
}
