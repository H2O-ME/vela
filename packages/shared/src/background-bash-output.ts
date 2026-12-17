import { z } from "zod";
import { idSchema, timestampSchema } from "./ids.js";

export const BACKGROUND_BASH_OUTPUT_MAX_BYTES = 8192;
export const backgroundWorkTargetSchema = z.object({ sessionId: idSchema, workId: idSchema }).strict();
export type BackgroundWorkTarget = z.infer<typeof backgroundWorkTargetSchema>;
const backgroundBashStatusSchema = z.enum(["running", "completed", "failed", "timed_out", "cancelled", "spawn_error"]);

/** 会话只投递任务元数据。输出由原会话按 workId 单独读取。 */
export const backgroundBashJobSchema = z.object({
  taskKind: z.literal("bash"), workId: idSchema, toolCallId: idSchema,
  title: z.string(), status: backgroundBashStatusSchema,
  startedAt: timestampSchema, endedAt: timestampSchema.optional(), cancellable: z.boolean(),
}).strict();
export type BackgroundBashJob = z.infer<typeof backgroundBashJobSchema>;
export const backgroundBashOutputSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("output"), workId: idSchema, status: backgroundBashStatusSchema,
    output: z.string().max(BACKGROUND_BASH_OUTPUT_MAX_BYTES), truncated: z.boolean(),
  }).strict(),
  z.object({ kind: z.literal("unavailable") }).strict(),
]);
export type BackgroundBashOutput = z.infer<typeof backgroundBashOutputSchema>;
