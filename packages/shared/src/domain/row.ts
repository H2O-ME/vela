import { z } from "zod";
import { timestampSchema } from "../ids.js";
import { chatAttachmentRefSchema } from "./attachment.js";

/**
 * 会话内容以"行（row）"为最小单位持久化，而不是可变的消息树。
 *
 * 形状逐字对齐 ZCode `zcode-protocol-v4/rows.ts`：
 * - 行自包含：渲染一行所需字段全在该行内，不需要回溯其他行。
 * - 文本增长用 append 语义（row.delta），结构变化才整行替换（row.upserted）。
 * - turn 是行的标签，不是行的容器。
 *
 * 行类型集合是 ZCode 的**子集**，不是自造集合：
 * - 已实现：`turnHeader` / `userInput` / `assistantText` / `reasoning` / `toolCall` /
 *   `timelineMarker` / `systemReminder` / `subagent`。
 * - ZCode 另有 `artifact` / `hookInvocation`，对应能力（产物、hooks）在 Vela
 *   尚未实现，落地时按 ZCode 的形状追加，不要新造行类型。
 *
 * 曾经的 `turnDivider` / `notice` 是自造类型，已按 ZCode 替换：
 * - turn 边界与终态属于 `turnHeader`（`state` 闭集 `completedSuccess` /
 *   `completedInterrupted`）；
 * - 运行期错误属于会话状态 `control.lastError`，不是一行文本。
 */
export const rowKindSchema = z.enum([
  "turnHeader",
  "userInput",
  "assistantText",
  "reasoning",
  "toolCall",
  "timelineMarker",
  "systemReminder",
  "subagent",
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

/**
 * RowBase。
 *
 * 照 ZCode：`sessionId` 不在行上——帧本身属于某个会话，行再带一次只会出现
 * "行说 A、帧说 B"的分叉。ZCode 的 `entityId` / `productTurnId` / `createdAtSeq` /
 * `actions` 服务于 fork、编辑重跑与分页，Vela 尚未实现这些能力，暂不引入。
 */
export const rowBaseSchema = z.object({
  rowId: z.number().int().nonnegative(),
  turnId: z.string().min(1),
  kind: rowKindSchema,
  createdAt: timestampSchema,
});

export const turnHeaderOriginSchema = z.enum([
  "userInput",
  "backgroundResult",
  "goalContinuation",
  "editRerun",
  "workflowLaunch",
]);

export type TurnHeaderOrigin = z.infer<typeof turnHeaderOriginSchema>;

/**
 * 一轮内的文件变更摘要（照 ZCode `turnHeaderRowSchema.fileChanges`）。
 *
 * 只有聚合值：`files` / `additions` / `deletions` 与撤销状态。逐文件明细
 * （路径、行数、补丁）由文件变更服务按需查询，不放进每一份快照——
 * 长期会话累计的明细会让帧体积失控，而多数轮次用户并不会展开。
 */
export const turnFileChangeSummarySchema = z.object({
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  files: z.number().int().nonnegative(),
  /** `reverted` 后卡片保留并显示「已撤销」，撤销按钮消失（ZCode 同款）。 */
  state: z.enum(["active", "interrupted", "reverted"]).optional(),
  rewindRevision: z.number().int().nonnegative().optional(),
});

export type TurnFileChangeSummary = z.infer<typeof turnFileChangeSummarySchema>;

export const turnHeaderRowSchema = rowBaseSchema.extend({
  kind: z.literal("turnHeader"),
  origin: turnHeaderOriginSchema,
  /** 终态闭集照 ZCode：`cancelled` 不是独立状态，中断收口为 completedInterrupted。 */
  state: z.enum([
    "running",
    "completedSuccess",
    "completedInterrupted",
    "failed",
  ]),
  startedAt: timestampSchema,
  endedAt: timestampSchema.optional(),
  /**
   * 权威工时：排除权限等待/用户输入等待后的执行时间（ZCode `activeMs`）。
   * 完成态状态行优先用它；旧行没有该字段时才回落到 endedAt - startedAt。
   */
  activeMs: z.number().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  /** 最后一次请求占用，与本轮累计输出分开保存。 */
  contextTokens: z.number().int().nonnegative().optional(),
  contextEstimated: z.boolean().optional(),
  contextThroughRowId: z.number().int().nonnegative().optional(),
  modelDurationMs: z.number().nonnegative().optional(),
  /** Write/Edit 产生的文件变更汇总；没有写文件时缺省。 */
  fileChanges: turnFileChangeSummarySchema.optional(),
});

export type TurnHeaderRow = z.infer<typeof turnHeaderRowSchema>;

export const userInputRowSchema = rowBaseSchema.extend({
  kind: z.literal("userInput"),
  text: z.string(),
  /** 命令展开结果仅供 Host 历史水合。展示、标题和复制都使用 text。 */
  modelInput: z.string().optional(),
  /** 显式引用技能时的模型输入快照。显示、标题及编辑仍使用用户原文。 */
  textWithSkillContext: z.string().optional(),
  /**
   * 本轮用户附件（图片 / 文本文件）。
   *
   * 行只存引用元数据，文件本体在 `<userData>/attachments/`；历史水合时由
   * Host 读回内容（图片 → provider 视觉输入，文本 → 内联上下文）。
   * 旧行没有该字段，缺省视为无附件。
   */
  attachments: z.array(chatAttachmentRefSchema).optional(),
});

export const assistantTextRowSchema = rowBaseSchema.extend({
  kind: z.literal("assistantText"),
  text: z.string(),
  /**
   * 照 ZCode 的 `state` 闭集，取代自造的 `streaming: boolean`。
   * 追加只能进 `state="streaming"` 的行；中断与失败必须可区分——
   * 布尔值把"正常说完"和"被停止"压成同一种终态，UI 无法如实展示。
   */
  state: z.enum(["streaming", "complete", "interrupted", "failed"]),
});

export type AssistantTextRow = z.infer<typeof assistantTextRowSchema>;

export const reasoningRowSchema = rowBaseSchema.extend({
  kind: z.literal("reasoning"),
  text: z.string(),
  state: z.enum(["streaming", "complete", "interrupted"]),
  durationMs: z.number().nonnegative().optional(),
});

export type ReasoningRow = z.infer<typeof reasoningRowSchema>;

/**
 * 工具行的错误载荷。
 *
 * 照 ZCode `toolCallRowSchema.error`：`{ code, message }` 两个字段都必有。
 * 不采用裸字符串的原因：`code` 是机器可判的分支依据（例如 `permission_denied`
 * 与 `execution_failed` 在 UI 与模型两侧的处理完全不同），而 `message` 仅供人读。
 */
export const toolCallErrorSchema = z
  .object({
    code: z.string().min(1),
    message: z.string(),
  })
  .strict();

export type ToolCallError = z.infer<typeof toolCallErrorSchema>;

/**
 * 工具终态 output。
 *
 * 照 ZCode `toolOutputSchema`：文本与截断信息是**对象**，不是裸字符串。
 * `truncated` 存在时 `ref` 指向按需拉取的完整内容（Vela 尚未实现 range 拉取，
 * 但形状先对齐：裸字符串没有位置再塞截断元数据，只能再改一次协议）。
 */
export const toolOutputSchema = z.object({
  text: z.string(),
  truncated: z
    .object({
      totalBytes: z.number(),
      ref: z.string(),
    })
    .optional(),
});

export type ToolOutput = z.infer<typeof toolOutputSchema>;

export const toolCallRowSchema = rowBaseSchema.extend({
  kind: z.literal("toolCall"),
  toolCallId: z.string().min(1),
  toolName: z.string().min(1),
  status: toolCallStatusSchema,
  inputText: z.string(),
  /** 参数定稿后才有；缺席 = 仍在流式产出参数（ZCode 同形）。 */
  input: z.unknown().optional(),
  output: toolOutputSchema.optional(),
  /** status=error 时必带（ZCode 同约束）。 */
  error: toolCallErrorSchema.optional(),
  /**
   * pendingApproval 时指向 pendingInteractions 的 interactionId（ZCode 同形）。
   * 让冷快照能双向核对"工具行 ↔ 审批项"；结束执行后清空。
   */
  approvalInteractionId: z.string().optional(),
  startedAt: timestampSchema.optional(),
  endedAt: timestampSchema.optional(),
});

export type ToolCallRow = z.infer<typeof toolCallRowSchema>;

/**
 * 时间线标记。
 *
 * 照 ZCode `timelineMarkerRowSchema`：会话域事件（压缩、fork、模型切换）是标记行，
 * 不是 assistant 文本，也不是自造的 `notice`。
 *
 * 当前记录手动、自动上下文压缩的进度及摘要边界。
 */
export const timelineMarkerPayloadSchema = z.object({
  type: z.literal("compact"),
  origin: z.enum(["manual", "auto"]),
  status: z.enum(["running", "success", "failed", "noop", "cancelled"]),
  tokensBefore: z.number().optional(),
  tokensAfter: z.number().optional(),
  /**
   * 压缩摘要正文（成功时）。ZCode 把 summary 存成隐藏 user 消息；
   * Vela 将摘要和需保留的原文起点写在同一行，重建模型消息时一并使用。
   */
  summary: z.string().optional(),
  /** 保留原文的首个用户输入行。早期版本仅写摘要与所属 turnId。 */
  preservedFromRowId: z.number().int().nonnegative().optional(),
});

export type TimelineMarkerPayload = z.infer<typeof timelineMarkerPayloadSchema>;

export const timelineMarkerRowSchema = rowBaseSchema.extend({
  kind: z.literal("timelineMarker"),
  /** 泳道语义由投影裁决，UI 不按 marker type 反推（ZCode 同规则）。 */
  lane: z
    .enum(["assistantWork", "turnTailBoundary", "lightBoundary"])
    .optional(),
  marker: timelineMarkerPayloadSchema,
});

export type TimelineMarkerRow = z.infer<typeof timelineMarkerRowSchema>;

/**
 * 系统提醒（ZCode `RuntimeAttachmentEntry` 的隐藏公告）。
 *
 * 对齐依据：ZCode 把这类内容持久化成 `synthetic: true` / `uiVisibility: hidden`
 * / `providerVisibility: visible` 的 **user 消息**，part 里存未包装的原文，
 * provider 请求时统一包成 `<system-reminder>`（`provider-request-messages.ts:320-337`
 * + `source.ts:270-279`）。Vela 的行模型没有隐藏消息，因此新增这种行承载它：
 *
 * - **UI 不渲染**（`source` 是闭集，UI 侧直接返回 null）；
 * - **进模型历史**，水合时包 `<system-reminder>`，`role: "user"`；
 * - `source` 用闭集而不是自由字符串：ZCode 的注释记录了原因——
 *   旧版 App 按封闭列表校验该字段，未知值会让它**拒绝整个会话**。
 *   Vela 这里同样只放已实现的来源，新增来源必须同步改 schema。
 */
export const systemReminderSourceSchema = z.enum([
  "skills_listing",
  // Agent 类型清单公告（ZCode `subagent/listing.ts` 的
  // `agent_listing_delta`，同一套"只公告新增、删除不通知"语义）。
  "agent_listing",
]);

export type SystemReminderSource = z.infer<typeof systemReminderSourceSchema>;

/**
 * 技能清单公告增量（ZCode `SkillsListingDelta`，逐字）。
 *
 * 持久化"这条公告列了哪些技能（显示名）与整行指纹"，两个数组等长。
 * 恢复只信结构化数据，**不从正文推断已公告的行**——正文可能因预算降级
 * 变成"名称 + 路径"形式，按正文反推会漏判。
 */
export const skillsListingDeltaSchema = z.object({
  names: z.array(z.string()),
  fingerprints: z.array(z.string()),
});

export type SkillsListingDeltaPayload = z.infer<
  typeof skillsListingDeltaSchema
>;

/**
 * Agent 类型清单公告增量（ZCode `AgentListingDelta`，逐字）。
 *
 * ZCode 的校验规则（`parseAgentListingDelta`）一并搬过来：
 * `addedTypes` 与 `addedLines` 等长且各自无重复、`removedTypes` 无重复、
 * 且同一类型不能同时出现在增删两侧。恢复只信这份结构化数据。
 */
export const agentListingDeltaSchema = z.object({
  addedTypes: z.array(z.string()),
  addedLines: z.array(z.string()),
  removedTypes: z.array(z.string()),
  isInitial: z.boolean(),
  showConcurrencyNote: z.boolean(),
});

export type AgentListingDeltaPayload = z.infer<typeof agentListingDeltaSchema>;

export const systemReminderRowSchema = rowBaseSchema.extend({
  kind: z.literal("systemReminder"),
  source: systemReminderSourceSchema,
  /** 未包装的原文（不含 `<system-reminder>` 标签；水合时再加）。 */
  text: z.string(),
  /** 增量公告的指纹；非增量来源可缺省。 */
  skillsListingDelta: skillsListingDeltaSchema.optional(),
  /** Agent 类型清单增量（同 ZCode `metadata.agentListingDelta`）。 */
  agentListingDelta: agentListingDeltaSchema.optional(),
});

export type SystemReminderRow = z.infer<typeof systemReminderRowSchema>;

/**
 * 子智能体执行行（照 ZCode `subagentRowSchema` 逐字）。
 *
 * 与 Agent/Task 工具行**分开**：工具行表达"发起了一次工具调用"，subagent 行表达
 * "派生了一个子智能体生命周期"。两者靠 `parentToolCallId` 精确配对——并发
 * spawn 时工具行按模型输出顺序到达，subagent 行按调度顺序到达，FIFO 会错配。
 *
 * 存在 `childSessionId` → UI 可下钻订阅对应子会话（不内嵌 child rows）。
 * Vela 的 child session 已是真实会话行（sessionKind=subagent_child）。
 */
export const subagentRowSchema = rowBaseSchema.extend({
  kind: z.literal("subagent"),
  /** 触发该子智能体的 Agent/Task 工具调用（并发 spawn 的配对依据）。 */
  parentToolCallId: z.string().optional(),
  subagentType: z.string(),
  status: z.enum(["running", "success", "failed", "cancelled"]),
  summaryText: z.string(),
  childSessionId: z.string().optional(),
  backgrounded: z.literal(true).optional(),
  workId: z.string().optional(),
  startedAt: timestampSchema.optional(),
  endedAt: timestampSchema.optional(),
});

export type SubagentRow = z.infer<typeof subagentRowSchema>;

/**
 * wire 上的行。deltas（`row.appended` / `row.upserted`）用它，
 * 解析失败必须拒帧——丢一条行变更会让客户端投影与权威发散。
 */
export const conversationRowSchema = z.discriminatedUnion("kind", [
  turnHeaderRowSchema,
  userInputRowSchema,
  assistantTextRowSchema,
  reasoningRowSchema,
  toolCallRowSchema,
  timelineMarkerRowSchema,
  systemReminderRowSchema,
  subagentRowSchema,
]);

export type WireConversationRow = z.infer<typeof conversationRowSchema>;

/**
 * 「这一行读不懂」的占位行（照 ZCode 10-protocol-spec §4.4.9）。
 * **发送端永远不产出它**，由消费端合成。
 *
 * 存在理由：旧数据里可能有已删除的行类型（`turnDivider` / `notice`），
 * 新客户端如果因一行解析失败就拒掉整帧，会话会永久打不开。
 * 逐行降级让快照永远可读，只有真正读不懂的那一行退化成占位。
 *
 * 只保留 RowBase 里最稳定的字段：rowId/turnId 决定身份与排序，createdAt 决定时间轴位置。
 */
export interface UnreadableConversationRow {
  kind: "unreadable";
  rowId: number;
  turnId: string;
  createdAt: number;
  /** 原帧里那一行自报的 kind，用于区分"未知行类型"与"已知类型但字段偏斜"。 */
  sourceKind: string;
}

export const unreadableRowSchema = z
  .object({
    rowId: z.number(),
    turnId: z.string(),
    createdAt: timestampSchema,
    kind: z.string(),
    sourceKind: z.string().optional(),
  })
  .transform(
    (row): UnreadableConversationRow => ({
      kind: "unreadable",
      rowId: row.rowId,
      turnId: row.turnId,
      createdAt: row.createdAt,
      sourceKind: row.kind === "unreadable" ? row.sourceKind ?? row.kind : row.kind,
    }),
  );

/**
 * 展示用的行：先按严格 union 解析，失败才退到占位行。
 * 只用于 snapshot 与历史回补，不用于 deltas（封闭规则：delta 解析失败必须拒帧）。
 *
 * union 的顺序是语义的一部分：严格成员必须排在前面。
 */
export const displayConversationRowSchema = z.union([
  conversationRowSchema,
  unreadableRowSchema,
]);

/** 消费端能持有的行。渲染侧的 switch 必须覆盖 `unreadable`。 */
export type ConversationRow = WireConversationRow | UnreadableConversationRow;

export type ConversationRowOf<K extends RowKind> = Extract<
  WireConversationRow,
  { kind: K }
>;

/** 窄化到 wire 行。分享导出、fork 目标等只能作用于真正读得懂的行。 */
export function isWireConversationRow(
  row: ConversationRow,
): row is WireConversationRow {
  return row.kind !== "unreadable";
}
