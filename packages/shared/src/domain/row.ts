import { z } from "zod";
import { idSchema, timestampSchema } from "../ids.js";

/**
 * 会话内容以"行（row）"为最小单位持久化，而不是可变的消息树。
 *
 * 设计约束（借鉴 ZCode v4 projection）：
 * - 行自包含：渲染一行所需字段全在该行内，不需要回溯其他行。
 * - 文本增长用 append 语义（row.delta），结构变化才整行替换（row.upserted）。
 * - turn 是行的标签，不是行的容器，避免深层嵌套与重排。
 */
export const rowKindSchema = z.enum([
  "userInput",
  "assistantText",
  "reasoning",
  "toolCall",
  "turnDivider",
  "notice",
]);

export type RowKind = z.infer<typeof rowKindSchema>;

export const toolCallStatusSchema = z.enum([
  "inputStreaming",
  "pendingApproval",
  "running",
  "success",
  "error",
  "cancelled",
]);

export type ToolCallStatus = z.infer<typeof toolCallStatusSchema>;

export const rowBaseSchema = z.object({
  rowId: z.number().int().nonnegative(),
  sessionId: idSchema,
  turnId: z.string().min(1),
  kind: rowKindSchema,
  createdAt: timestampSchema,
});

export const userInputRowSchema = rowBaseSchema.extend({
  kind: z.literal("userInput"),
  text: z.string(),
});

export const assistantTextRowSchema = rowBaseSchema.extend({
  kind: z.literal("assistantText"),
  text: z.string(),
  streaming: z.boolean(),
});

export const reasoningRowSchema = rowBaseSchema.extend({
  kind: z.literal("reasoning"),
  text: z.string(),
  streaming: z.boolean(),
});

export const toolCallRowSchema = rowBaseSchema.extend({
  kind: z.literal("toolCall"),
  toolCallId: z.string().min(1),
  toolName: z.string().min(1),
  status: toolCallStatusSchema,
  inputText: z.string(),
  input: z.unknown().nullable(),
  output: z.string().nullable(),
  error: z.string().nullable(),
  startedAt: timestampSchema.nullable(),
  endedAt: timestampSchema.nullable(),
});

export const turnDividerRowSchema = rowBaseSchema.extend({
  kind: z.literal("turnDivider"),
  state: z.enum(["running", "completed", "failed", "cancelled"]),
  modelLabel: z.string().nullable(),
  inputTokens: z.number().int().nonnegative().nullable(),
  outputTokens: z.number().int().nonnegative().nullable(),
});

export const noticeRowSchema = rowBaseSchema.extend({
  kind: z.literal("notice"),
  level: z.enum(["info", "warning", "error"]),
  text: z.string(),
});

export const conversationRowSchema = z.discriminatedUnion("kind", [
  userInputRowSchema,
  assistantTextRowSchema,
  reasoningRowSchema,
  toolCallRowSchema,
  turnDividerRowSchema,
  noticeRowSchema,
]);

export type ConversationRow = z.infer<typeof conversationRowSchema>;

export type ConversationRowOf<K extends RowKind> = Extract<ConversationRow, { kind: K }>;
