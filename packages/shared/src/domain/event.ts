import { z } from "zod";
import { idSchema, timestampSchema } from "../ids.js";
import { conversationRowSchema } from "./row.js";

/**
 * 会话增量协议：snapshot 全量、delta 增量，客户端按 seq 判断是否连续。
 *
 * - snapshot 在订阅开始、断线重连、检测到 gap 时下发。
 * - delta 只在 seq 连续时应用；发现跳号即要求 resync。
 * 这样客户端永远不需要猜测状态，只需"连续就追加、不连续就重新拉快照"。
 *
 * row 用 `conversationRowSchema` 而不是 `z.unknown()`：
 * 协议层必须声明自己传输什么，客户端才能在不写类型断言的前提下应用 delta。
 * 用 unknown 会让每个消费点被迫 `as ConversationRow`——而那层断言恰好是
 * "协议与实际不一致"最容易藏身的地方。
 */
export const deltaOpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("row.appended"), row: conversationRowSchema }),
  z.object({ op: z.literal("row.upserted"), row: conversationRowSchema }),
  z.object({ op: z.literal("row.delta"), rowId: z.number().int(), append: z.string() }),
  z.object({ op: z.literal("row.removed"), rowId: z.number().int() }),
  z.object({ op: z.literal("session.status"), status: z.string() }),
  z.object({ op: z.literal("session.title"), title: z.string() }),
]);

export type DeltaOp = z.infer<typeof deltaOpSchema>;

export const conversationFrameSchema = z
  .object({
    subscriptionId: z.string().min(1),
    fromSeq: z.number().int().nonnegative(),
    toSeq: z.number().int().nonnegative(),
    payload: z.discriminatedUnion("kind", [
      z.object({
        kind: z.literal("snapshot"),
        sessionId: idSchema,
        status: z.string(),
        title: z.string(),
        rows: z.array(conversationRowSchema),
      }),
      z.object({ kind: z.literal("deltas"), deltas: z.array(deltaOpSchema) }),
    ]),
  })
  .strict();

export type ConversationFrame = z.infer<typeof conversationFrameSchema>;

/** 权限审批请求：Agent 调用高风险工具前必须得到用户裁决。 */
export const permissionRequestSchema = z
  .object({
    requestId: idSchema,
    sessionId: idSchema,
    toolCallId: z.string().min(1),
    toolName: z.string().min(1),
    reason: z.string(),
    input: z.unknown(),
    createdAt: timestampSchema,
  })
  .strict();

export type PermissionRequest = z.infer<typeof permissionRequestSchema>;

export const permissionDecisionSchema = z.enum(["allow", "allow_session", "deny"]);

export type PermissionDecision = z.infer<typeof permissionDecisionSchema>;
