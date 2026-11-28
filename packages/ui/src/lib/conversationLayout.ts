/**
 * 对话内容列宽度。
 *
 * 对齐 ZCode v4.0.0 `v4/conversationLayout.ts`：
 * - 会话态 `w-full max-w-6xl`，内容列随会话面板宽度变化，最宽 1152px；
 * - 草稿态 `max-w-2xl`。
 *
 * v4.0.0 删除了旧版 864px / 1280px 的 `calc(100% - 6rem/24rem)` 方案：
 * 右侧状态胶囊已迁到输入框区域，不再占用消息列侧边空间。
 * `@container/conversation` 仍保留，供轮内容使用 `@md/conversation:px-6`
 * 以及窄窗口下的响应式内边距。
 */
export const CONVERSATION_CONTENT_WIDTH_CLASS_NAME = "w-full max-w-6xl";

/** 草稿页内容列：ZCode `CONVERSATION_DRAFT_CONTENT_WIDTH_CLASS_NAME`。 */
export const CONVERSATION_DRAFT_CONTENT_WIDTH_CLASS_NAME = "max-w-2xl";
