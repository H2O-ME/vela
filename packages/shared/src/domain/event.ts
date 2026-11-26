import { z } from "zod";
import { idSchema, timestampSchema } from "../ids.js";
import {
  conversationRowSchema,
  displayConversationRowSchema,
  type ConversationRow,
} from "./row.js";
import {
  sessionControlSchema,
  sessionMetaStateSchema,
  sessionUsageStateSchema,
} from "./session.js";

/**
 * 会话增量协议：snapshot 全量、delta 增量，客户端按 seq 判断是否连续。
 *
 * 形状对齐 ZCode `zcode-protocol-v4/{snapshot,delta}.ts`：
 * - 快照是 A 区（control / meta / usage / pendingInteractions）+ B 区（rows 窗口）。
 * - delta 操作集合封闭：`row.appended` / `row.upserted` / `row.removed` /
 *   `row.delta` / `state.updated`。没有 row.inserted、没有字段级 JSON patch——
 *   表达不了的结构变化一律发新快照，刻意压缩客户端错误面。
 * - 客户端只在 seq 连续时应用；跳号一律 resync，不做"修复"。
 *
 * 自造的 `session.status` / `session.title` 两条 delta 已删除：
 * ZCode 只有 `state.updated`（键级整体替换），状态与标题都是它的键。
 */

/**
 * 协议限额。照 ZCode `PROTOCOL_V4_LIMITS` 的对应项：
 * 快照只下发尾部窗口，帧超过 1 MiB 时由发送端丢弃，客户端靠 seq 断档 resync。
 */
export const PROTOCOL_LIMITS = {
  maxFrameBytes: 1024 * 1024,
  snapshotTailWindowRows: 60,
} as const;

export const PROTOCOL_VERSION = 1;

/**
 * 行内可流式追加的字段路径。
 *
 * 照 ZCode `streamablePathSchema`。客户端收到 `row.delta` 时必须知道往哪一列追加；
 * 曾经靠"行类型猜"，结果 toolCall 的增量被整段丢弃。
 * `summaryText` 属于 subagent 行（尚未实现），协议先保留以免再改一次。
 */
export const streamablePathSchema = z.enum(["text", "inputText", "output.text", "summaryText"]);

export type StreamablePath = z.infer<typeof streamablePathSchema>;

// ── pendingInteractions（阻塞交互 → 状态）────────────────────────────────────
//
// 权限请求是**会话状态**，不是 Host 反向发给 renderer 的一次性 RPC 请求。
// ZCode 把挂起交互放进快照与 `state.updated`，于是：
// - 重连/resync 后审批条依然在（一次性请求在重连后就永远丢了）；
// - 同一会话可以同时挂起多个交互；
// - "等待授权"不再需要一种阶段来表示（phase 保持 running）。
//
// 之前的 `permission.request` / `permission.dismiss` 旁路协议已删除。

export const permissionRequestPayloadSchema = z.object({
  kind: z.literal("permission"),
  toolCallId: z.string(),
  toolName: z.string(),
  /** 人类可读的请求理由。 */
  summary: z.string(),
  /** 工具入参原样，供 UI 展示与用户判断。 */
  detail: z.unknown(),
});

export type PermissionRequestPayload = z.infer<typeof permissionRequestPayloadSchema>;

export const pendingInteractionSchema = z.object({
  interactionId: z.string(),
  kind: z.literal("permission"),
  /** 关联的工具行；null = 会话级交互（当前没有）。 */
  anchorRowId: z.number().nullable(),
  createdAt: timestampSchema,
  payload: permissionRequestPayloadSchema,
});

export type PendingInteraction = z.infer<typeof pendingInteractionSchema>;

// ── state.updated ───────────────────────────────────────────────────────────

/**
 * 状态补丁：键级整体替换（Object.assign），键集合封闭，键内绝不深合并。
 * 深合并是状态错乱之母——patch 里出现的键必须能独立描述自身完整值。
 */
export const statePatchSchema = z.object({
  /** 本次变化之后的会话状态版本（Vela 与 seq 同源，见 SessionRuntime 注释）。 */
  revision: z.number().optional(),
  control: sessionControlSchema.optional(),
  meta: sessionMetaStateSchema.optional(),
  usage: sessionUsageStateSchema.optional(),
  pendingInteractions: z.array(pendingInteractionSchema).optional(),
});

export type StatePatch = z.infer<typeof statePatchSchema>;

export const deltaOpSchema = z.discriminatedUnion("op", [
  // delta 用严格 union：消费端读不懂一条行变更，说明投影已经开始发散，必须拒帧。
  z.object({ op: z.literal("row.appended"), row: conversationRowSchema }),
  z.object({ op: z.literal("row.upserted"), row: conversationRowSchema }),
  // 删除该行及之后所有（edit/retry 分支），ZCode `fromRowId` 语义。
  z.object({ op: z.literal("row.removed"), fromRowId: z.number().int() }),
  z.object({
    op: z.literal("row.delta"),
    rowId: z.number().int(),
    path: streamablePathSchema,
    append: z.string(),
  }),
  z.object({ op: z.literal("state.updated"), patch: statePatchSchema }),
]);

export type DeltaOp = z.infer<typeof deltaOpSchema>;

/**
 * 行窗口（B 区）。
 *
 * 快照只带尾部窗口（`snapshotTailWindowRows`），`totalCount` / `firstRowId`
 * 让客户端知道"上面还有没有"。不带整段历史的理由与 ZCode 相同：
 * 会话越长，每次重连搬运的行越多，而用户实际只会从尾部往回看。
 */
export const rowsWindowSchema = z.object({
  window: z.array(displayConversationRowSchema),
  totalCount: z.number(),
  firstRowId: z.number().nullable(),
});

export type RowsWindow = z.infer<typeof rowsWindowSchema>;

export const conversationSnapshotSchema = z.object({
  kind: z.literal("snapshot"),
  protocolVersion: z.literal(PROTOCOL_VERSION),
  sessionId: idSchema,
  /**
   * 行日志代际。
   *
   * 日志被整体重写（当前没有这种操作）时代际必须变化，客户端据此丢弃缓存行。
   * Vela 的行日志只追加，所以代际由会话创建时间派生，永不变更。
   */
  logEpoch: z.string(),
  /** 快照对齐水位（= 所在帧 toSeq）。 */
  seq: z.number(),
  revision: z.number(),
  control: sessionControlSchema,
  meta: sessionMetaStateSchema,
  usage: sessionUsageStateSchema,
  pendingInteractions: z.array(pendingInteractionSchema),
  rows: rowsWindowSchema,
});

export type ConversationSnapshot = z.infer<typeof conversationSnapshotSchema>;

export const conversationFrameSchema = z
  .object({
    subscriptionId: z.string().min(1),
    fromSeq: z.number().int().nonnegative(),
    toSeq: z.number().int().nonnegative(),
    payload: z.discriminatedUnion("kind", [
      conversationSnapshotSchema,
      z.object({ kind: z.literal("deltas"), deltas: z.array(deltaOpSchema) }),
    ]),
  })
  .strict();

export type ConversationFrame = z.infer<typeof conversationFrameSchema>;

/** 客户端持有的会话投影（快照 + 已应用增量）。 */
export interface ConversationProjection {
  rows: ConversationRow[];
  control: z.infer<typeof sessionControlSchema>;
  meta: z.infer<typeof sessionMetaStateSchema>;
  usage: z.infer<typeof sessionUsageStateSchema>;
  pendingInteractions: PendingInteraction[];
  totalCount: number;
  firstRowId: number | null;
  seq: number;
  revision: number;
}

// ── 权限裁决 ────────────────────────────────────────────────────────────────

export const permissionDecisionSchema = z.enum(["allow", "deny"]);

export type PermissionDecision = z.infer<typeof permissionDecisionSchema>;

/**
 * 权限规则与规则更新。
 *
 * 照 ZCode `contracts/src/interfaces/permission.port.ts` 的
 * `PermissionRuleValue` / `PermissionUpdate`：用户选择"本会话始终允许"时，
 * 协议上不是新增一个 `allow_session` 裁决值，而是 `decision: "allow"` 加一条
 * **会话级规则更新**。区别很重要：
 *
 * - 裁决值描述"这一次怎么办"，规则更新描述"以后怎么办"；
 * - ZCode 的持久化规则与会话规则走不同字段（`permissionUpdates` vs
 *   `sessionPermissionUpdates`），后者永不落盘。Vela 目前只实现会话级。
 */
export const permissionRuleBehaviorSchema = z.enum(["allow", "deny", "ask"]);

export type PermissionRuleBehavior = z.infer<typeof permissionRuleBehaviorSchema>;

export const permissionRuleValueSchema = z
  .object({
    toolName: z.string().min(1),
    ruleContent: z.string().optional(),
  })
  .strict();

export type PermissionRuleValue = z.infer<typeof permissionRuleValueSchema>;

export const permissionUpdateSchema = z
  .object({
    type: z.literal("addRules"),
    behavior: permissionRuleBehaviorSchema,
    rules: z.array(permissionRuleValueSchema).min(1),
  })
  .strict();

export type PermissionUpdate = z.infer<typeof permissionUpdateSchema>;
