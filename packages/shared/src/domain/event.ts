import { z } from "zod";
import { idSchema, timestampSchema } from "../ids.js";
import { backgroundBashJobSchema, type BackgroundBashJob } from "../background-bash-output.js";
import { modelSelectionSchema } from "./model.js";
import { chatAttachmentRefSchema } from "./attachment.js";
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
import { todoItemSchema, type TodoItem } from "./todo.js";
import { goalStateSchema, type GoalState } from "./goal.js";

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
  /** rows/range 单页上限；照 ZCode `PROTOCOL_V4_LIMITS.rowsRangeMaxLimit`。 */
  rowsRangeMaxLimit: 200,
} as const;

export const PROTOCOL_VERSION = 1;

/**
 * 行内可流式追加的字段路径。
 *
 * 照 ZCode `streamablePathSchema`。客户端收到 `row.delta` 时必须知道往哪一列追加；
 * 曾经靠"行类型猜"，结果 toolCall 的增量被整段丢弃。
 * `summaryText` 属于 subagent 行（尚未实现），协议先保留以免再改一次。
 */
export const streamablePathSchema = z.enum([
  "text",
  "inputText",
  "output.text",
  "summaryText",
]);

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

export type PermissionRuleBehavior = z.infer<
  typeof permissionRuleBehaviorSchema
>;

export const permissionRuleValueSchema = z
  .object({
    toolName: z.string().min(1),
    ruleContent: z.string().optional(),
    match: z.literal("exact").optional(),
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

/**
 * 审批选项（ZCode PermissionDialog 渲染 `request.options` 的宿主化）：
 * 选项由 Host 生成、随 payload 下发（含"本会话始终允许"的规则粒度），
 * UI 按 optionId 映射本地化标签，不自行编排规则。
 */
export const permissionOptionIdSchema = z.enum([
  "deny",
  "allow",
  "allowSession",
  "allowReadFile",
  "allowReadDirectory",
]);

export const externalReadScopeSchema = z.object({
  kind: z.enum(["file", "directory"]),
  path: z.string().min(1),
}).strict();
export type ExternalReadScope = z.infer<typeof externalReadScopeSchema>;

export type PermissionOptionId = z.infer<typeof permissionOptionIdSchema>;

export const permissionOptionSchema = z
  .object({
    optionId: permissionOptionIdSchema,
    /** 选中后随裁决一并提交的会话级规则（allowSession 时有值）。 */
    permissionUpdates: z.array(permissionUpdateSchema).optional(),
    description: z.string().optional(),
  })
  .strict();

export type PermissionOption = z.infer<typeof permissionOptionSchema>;

export const permissionRequestPayloadSchema = z.object({
  kind: z.literal("permission"),
  externalRead: externalReadScopeSchema.optional(),
  toolCallId: z.string(),
  toolName: z.string(),
  /** 人类可读的请求理由。 */
  summary: z.string(),
  /** 工具入参原样，供 UI 展示与用户判断。 */
  detail: z.unknown(),
  /** Host 生成的审批选项（ZCode `request.options`）；UI 按 optionId 渲染标签。 */
  options: z.array(permissionOptionSchema).min(1),
});

export type PermissionRequestPayload = z.infer<
  typeof permissionRequestPayloadSchema
>;

/**
 * 子代理来源标注（逐字照 ZCode `SubagentInteractionRequestOrigin`，
 * `contracts/src/interfaces/shared.ts:17-28`）。
 *
 * 为什么审批要带来源：child 会话是 auxiliary 会话，用户看不到它的审批条
 * （它不占任务列表、也没有自己的输入区）。ZCode 在 broker 层把请求的
 * `sessionId` 改写成 `parentSessionId` 并附 origin（`createSubagentInteractionBroker`），
 * 于是请求出现在父会话、归属仍指向真正发起它的那个子代理。
 */
export const subagentInteractionOriginSchema = z.object({
  kind: z.literal("subagent"),
  agentId: z.string(),
  agentType: z.string(),
  /** 派生它的子会话（真正执行工具的那条会话）。 */
  childSessionId: z.string(),
  /** 子代理当前轮次（ZCode `childTurnId`，可缺席）。 */
  childTurnId: z.string().optional(),
  /** 子代理任务描述（ZCode 是同字段的可选值）。 */
  description: z.string().optional(),
  /** 请求对外路由到的会话（= 这条交互挂在哪条会话上）。 */
  parentSessionId: z.string(),
  /** 派生子代理的那次 Agent 工具调用（UI 可据此回指父会话的工具行）。 */
  parentToolCallId: z.string().optional(),
  /** 父会话当前轮次（ZCode `parentTurnId`，可缺席）。 */
  parentTurnId: z.string().optional(),
});

export type SubagentInteractionOrigin = z.infer<
  typeof subagentInteractionOriginSchema
>;

export const pendingInteractionSchema = z.object({
  interactionId: z.string(),
  kind: z.literal("permission"),
  /** 关联的工具行；null = 会话级交互（当前没有）。 */
  anchorRowId: z.number().nullable(),
  createdAt: timestampSchema,
  /**
   * 来源：普通会话缺省（字段缺席），子代理派生的请求带 `kind: "subagent"`。
   * 落地在**父会话**的 `pendingInteractions` 里，`interactionId` 仍是 child 的。
   */
  origin: subagentInteractionOriginSchema.optional(),
  payload: permissionRequestPayloadSchema,
});

export type PendingInteraction = z.infer<typeof pendingInteractionSchema>;

/** Cross-session discovery carries identifiers only. Approval contents stay in the session. */
export interface PendingApprovalRef {
  sessionId: string;
  interactionId: string;
}

/** 同一审批可多次点开，确认消息必须对应 Windows 交付的那一次点击。 */
export interface ApprovalActivation extends PendingApprovalRef {
  activationId: string;
}

export interface ApprovalInboxSnapshot {
  requests: PendingApprovalRef[];
  /** Absent on subscription/reconnection and when a request ends. */
  added?: PendingApprovalRef;
}

// ── inputRouting（这条输入会被怎么处理）──────────────────────────────────────
//
// 照 ZCode `zcode-protocol-v4/snapshot.ts` 的 inputRouting：
// 路由是 **Host 的权威判断**，不是客户端按 `control.canStop` 猜出来的。
// Vela 只实现 startNow / enqueue 两种模式；guide / reject / choice
// 属于 steer、命令拦截与 held-queue 裁决，能力未落地前不会下发，
// 但枚举保持 ZCode 原样，避免以后新增模式时再改协议形状。
export const inputRoutingSchema = z.object({
  mode: z.enum(["startNow", "enqueue", "guide", "reject", "choice"]),
  /** mode=reject 时必带；enqueue/guide/choice 可带（例如回退原因）。 */
  reasonCode: z.string().optional(),
});

export type InputRouting = z.infer<typeof inputRoutingSchema>;

/**
 * 发送命令的投递覆盖（ZCode `sendText.requestedDelivery`，Desktop 只用前两档）：
 * - `startNow`：抢占当前 turn，切换期间按请求先后顺序优先于普通队列发送；
 * - `queue`：无论忙闲都入队。
 * 缺省 = Host 按 inputRouting 权威裁决。guide 依赖 steer 能力，Vela 未实现。
 */
export const requestedDeliverySchema = z.enum(["startNow", "queue"]);

export type RequestedDelivery = z.infer<typeof requestedDeliverySchema>;

// ── queue（运行中追加的输入）────────────────────────────────────────────────
//
// 照 ZCode `zcode-protocol-v4/snapshot.ts` 的 queue 段：
// - Host 持久化待发输入，冷启动后等待用户确认再续跑。
// - 运行中提交的输入入队，turn 正常结束后按序自动续跑（autoDrain）。
// - 队列项在被消费前不是 userInput 行：入队不产生对话内容，出队才落行。
//
// 支持文本项、附件引用与展开文本（`/init` 与自定义命令提交时冻结在入队瞬间）。
// ZCode 的编辑锁（editLock）在本仓库没有对应能力，不放进协议。

export const queueItemSchema = z.object({
  queueItemId: z.string().min(1),
  text: z.string(),
  /** 队列项携带的附件引用（与 userInput 行同形状）；出队发送时一起落行。 */
  attachments: z.array(chatAttachmentRefSchema).optional(),
  /**
   * 展开后的模型输入（`/init`、自定义命令）；缺席 = 与 `text` 相同。
   * 入队时冻结：命令文件在队列等待期间被改也不影响已提交的展开（ZCode 同纪律）。
   */
  modelInput: z.string().optional(),
  /** 旧队列无此字段时沿用会话当前配置。 */
  modelSelection: modelSelectionSchema.optional(),
  /** 入队时确定命令身份，出队才切换目标。旧队列项不会被重新解释为命令。 */
  commandKind: z.literal("sendGoalCommand").optional(),
  /** `promoting` = 已被选中即将启动；客户端应展示为不可编辑的过渡态。 */
  state: z.enum(["queued", "promoting"]),
  createdAt: timestampSchema,
});

export type QueueItem = z.infer<typeof queueItemSchema>;

export const queueStateSchema = z.object({
  items: z.array(queueItemSchema),
  /**
   * 是否在 turn 结束后自动消费队首。
   *
   * Host 重启后，仍在队列中的输入须由用户恢复。
   */
  autoDrain: z.boolean(),
  /**
   * 暂停原因（ZCode 同名字段）：stopped = 用户中断，error = 本轮出错，
   * manual = 用户手动暂停，restarted = Host 重启并恢复了队列。
   */
  pauseReason: z.enum(["stopped", "manual", "error", "restarted"]).optional(),
});

export type QueueState = z.infer<typeof queueStateSchema>;

// ── subagents（本会话派生的子智能体运行态投影）─────────────────────────────
//
// 逐字照 ZCode `zcode-protocol-v4/snapshot.ts` 的 `subagentProjectionStateSchema`。
//
// **为什么单独有这份投影，而不只靠父会话里的 `subagent` 行**：
// 行是"发生过什么"（append-only 事件流，随轮次折叠进历史），投影是"现在怎样"
// （running / ended 的可变更集合）。ZCode 的 composer 状态胶囊、右侧 tab 回收、
// 打开子会话入口全都读这份投影；只读行的话，用户收起历史后子代理就"消失"了。
//
// `childSessionIds` 是本会话**全部**派生过的 child 会话（含已结束），
// 右侧 tab 按它判定哪些 tab 还有效；`endedTotal = childSessionIds.length - running.length`
// 由生产侧计算（ZCode `product-projection.ts` 同式）。

/** 运行中的子智能体摘要（ZCode `runningSubagentSummarySchema`）。 */
export const runningSubagentSummarySchema = z.object({
  childSessionId: z.string(),
  agentId: z.string().optional(),
  /** 触发它的 Agent/Task 工具调用；UI 据此与工具行配对。 */
  toolCallId: z.string().optional(),
  subagentType: z.string(),
  /** 打开右侧 tab 时用的可见标题（描述 / 任务名）。 */
  title: z.string(),
  summary: z.string().optional(),
  /**
   * `waiting` / `blocked` 是 ZCode 的进一步细分（等待子模型 / 等待授权）；
   * Vela 目前只产出 `running`，枚举保留 ZCode 原样以免以后再加形状。
   */
  status: z.enum(["running", "waiting", "blocked"]),
  /** 停止所需的执行代次；缺席 = 不可停（已结束或停止入口不可用）。 */
  stopControl: z
    .object({ taskId: z.string().min(1), executionId: z.string().min(1) })
    .strict()
    .optional(),
  startedAt: timestampSchema.optional(),
});

export type RunningSubagentSummary = z.infer<typeof runningSubagentSummarySchema>;

/** 已结束的子智能体摘要（ZCode 同 schema 的 ended 分支）。 */
export const endedSubagentSummarySchema = runningSubagentSummarySchema
  .omit({ status: true, stopControl: true })
  .extend({
    status: z.enum(["success", "failed", "cancelled"]),
    endedAt: timestampSchema.optional(),
  });

export type EndedSubagentSummary = z.infer<typeof endedSubagentSummarySchema>;

export const listSessionSubagentsQuerySchema = z.object({
  sessionId: idSchema, endedCursor: idSchema.optional(), endedLimit: z.number().int().min(1).max(100).optional(),
}).strict();
export const listSessionSubagentsResultSchema = z.object({
  ended: z.object({ items: z.array(endedSubagentSummarySchema), nextCursor: idSchema.optional() }).strict(),
}).strict();
export type ListSessionSubagentsQuery = z.infer<typeof listSessionSubagentsQuerySchema>;
export type ListSessionSubagentsResult = z.infer<typeof listSessionSubagentsResultSchema>;

export const subagentProjectionStateSchema = z.object({
  /** 本投影的版本号（与帧 seq 不同源：ZCode 同样两个计数器）。 */
  revision: z.number().int().nonnegative(),
  childSessionIds: z.array(z.string()),
  running: z.array(runningSubagentSummarySchema),
  endedTotal: z.number().int().nonnegative(),
  /**
   * 本批已结束摘要（尾部窗口）。完整历史目录走 cursor query，
   * 快照只带最近这批，避免长会话把每帧撑大。
   */
  ended: z.array(endedSubagentSummarySchema).optional(),
});

export type SubagentProjectionState = z.infer<typeof subagentProjectionStateSchema>;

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
  inputRouting: inputRoutingSchema.optional(),
  queue: queueStateSchema.optional(),
  /** 会话任务清单（TodoWrite 的整体替换结果）。 */
  todos: z.array(todoItemSchema).optional(),
  /** 子智能体运行态投影（整体替换，不做集合合并）。 */
  subagents: subagentProjectionStateSchema.optional(),
  backgroundWorks: z.array(backgroundBashJobSchema).optional(),
  /**
   * 会话目标投影（`null` = 已清除）；键级整体替换。
   * 照 ZCode 快照 A 区 `goal` 段：pause/resume/clear/验证终态都只换这一个键。
   */
  goal: goalStateSchema.nullable().optional(),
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

/**
 * rows/range：游标制行分页（ZCode `v4ConversationRowsRangeParamsSchema` 的子集）。
 *
 * 快照只带尾部窗口，更早的历史必须能按需取回——否则超出 60 行的会话永远
 * 卷不到顶。分页**无 index 语义**：全序 = rowId 升序，客户端按 rowId 合并。
 * `beforeRowId` 缺省表示从当前尾部向前。
 */
export const rowsRangeQuerySchema = z
  .object({
    sessionId: idSchema,
    beforeRowId: z.number().int().nonnegative().optional(),
    limit: z.number().int().min(1).max(PROTOCOL_LIMITS.rowsRangeMaxLimit),
  })
  .strict();

export type RowsRangeQuery = z.infer<typeof rowsRangeQuerySchema>;

export const rowsRangeResultSchema = z.object({
  /** rowId 升序；逐行降级，坏行退化成 unreadable 占位而不是整页失败。 */
  rows: z.array(displayConversationRowSchema),
  /** 服务端取值时的水位（Vela 的 revision 与 seq 同源）。 */
  atSeq: z.number(),
  atRevision: z.number().int().nonnegative(),
  atLogEpoch: z.string(),
  /** beforeRowId 方向是否还有更早的行。 */
  hasMore: z.boolean(),
});

export type RowsRangeResult = z.infer<typeof rowsRangeResultSchema>;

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
  inputRouting: inputRoutingSchema,
  queue: queueStateSchema,
  todos: z.array(todoItemSchema),
  /** 子智能体运行态投影；缺席 = 本会话从未派生过（客户端按空投影处理）。 */
  subagents: subagentProjectionStateSchema.optional(),
  backgroundWorks: z.array(backgroundBashJobSchema).optional(),
  /** 会话目标投影；缺席 = 从未设过目标（客户端按 `null` 处理，ZCode 同纪律）。 */
  goal: goalStateSchema.nullable().optional(),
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
  inputRouting: InputRouting;
  queue: QueueState;
  todos: TodoItem[];
  /** 子智能体运行态投影（空投影 = 从未派生）。 */
  subagents: SubagentProjectionState;
  backgroundWorks: BackgroundBashJob[];
  /** 会话目标投影（`null` = 没有目标）。 */
  goal: GoalState | null;
  totalCount: number;
  firstRowId: number | null;
  seq: number;
  revision: number;
}

// ── 权限裁决 ────────────────────────────────────────────────────────────────

export const permissionDecisionSchema = z.enum(["allow", "deny"]);

export type PermissionDecision = z.infer<typeof permissionDecisionSchema>;
