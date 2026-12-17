import { z } from "zod";
import { idSchema, timestampSchema } from "../ids.js";
import { modelSelectionSchema } from "./model.js";

/**
 * 会话状态模型，逐字对齐 ZCode `zcode-protocol-v4/snapshot.ts`。
 *
 * 为什么不再是扁平 `idle/running/waiting_approval/cancelled/error`：
 * - "等待授权"不是一种阶段，而是一个**阻塞交互**（`pendingInteractions`）。
 *   把它塞进阶段枚举后，同一时刻只能表达一种状态：一个会话既有挂起的权限请求、
 *   又在运行，扁平枚举必然丢掉其中之一。
 * - "被停止"与"正常完成"都是终态，ZCode 用 `completedInterrupted` 与
 *   `completedSuccess` 区分；`cancelled` 既不是阶段也不是终态。
 * - `canStop` / `stopState` / `lastError` 是可随时读取的控制面，不该混进内容面。
 */

export const sessionPhaseSchema = z.enum([
  "draft",
  "prewarming",
  "running",
  "completedSuccess",
  "completedInterrupted",
  "error",
]);

export type SessionPhase = z.infer<typeof sessionPhaseSchema>;

/**
 * 是否已结束（= 可安全删除、可归档的终态）。
 * 照 ZCode：由 phase 派生，不单独持久化，避免两处状态互相矛盾。
 */
export function isSessionEnded(phase: SessionPhase): boolean {
  return (
    phase === "completedSuccess" ||
    phase === "completedInterrupted" ||
    phase === "error"
  );
}

/**
 * 停止目标（ZCode 的 `stopTargetKind` 的子集）。
 *
 * Vela 当前只有前台轮次与工具两类可停止目标；子代理/压缩/目标续跑等
 * 随对应能力落地再追加，闭集加值必须与客户端同批发布。
 */
export const stopTargetKindSchema = z.enum([
  "assistant",
  "tool",
  "mixed",
  "unknown",
]);

export type StopTargetKind = z.infer<typeof stopTargetKindSchema>;

/**
 * 会话级错误。照 ZCode `sessionErrorInfoSchema` 的核心字段；
 * `detail` 是面向诊断浮层的完整报错（ZCode 详情对话框的正文），可缺席。
 */
export const sessionErrorInfoSchema = z.object({
  code: z.string(),
  message: z.string(),
  recoverable: z.boolean(),
  at: timestampSchema,
  source: z.enum(["provider", "runtime", "tool", "network"]),
  detail: z.string().optional(),
});

export type SessionErrorInfo = z.infer<typeof sessionErrorInfoSchema>;

/**
 * 控制面。快照 A 区的一部分，`state.updated` 按**键级整体替换**。
 * 绝不深合并：patch 里出现的键整体覆盖，缺席的键保持原值。
 */
export const sessionControlSchema = z.object({
  phase: sessionPhaseSchema,
  /** 派生值（= phase ∈ 终态），为 UI 便利保留。 */
  sessionEnded: z.boolean(),
  canStop: z.boolean(),
  stopState: z.enum(["idle", "stoppable", "stopping"]),
  stopTargetKind: stopTargetKindSchema,
  lastError: sessionErrorInfoSchema.nullable(),
  /**
   * 当前运行轮的跑动起点（Host 结构化下发；null/缺席 = 没有在跑的轮）。
   *
   * 这是运行时事实而非渲染行派生：冷快照截掉 turnHeader 时行扫描倒推会失败
   * （审计 A1），Composer 的「工作中 N 秒」必须直读本字段。
   * 与 turnHeader.startedAt 同源（登记 running 的同一时刻落账）。
   */
  runningStartedAt: timestampSchema.nullable().optional(),
});

export type SessionControl = z.infer<typeof sessionControlSchema>;

/**
 * 会话元信息（标题）。
 *
 * 照 ZCode `sessionMetaStateSchema`：`titleSource` 三态取代 Vela 自造的
 * `titleLocked: boolean`。区别在于它表达了"标题从哪来"：
 * - `default`：未命名，首条输入可以自动生成标题；
 * - `generated`：模型/规则生成，仍可被后续自动标题刷新；
 * - `custom`：用户显式重命名，自动标题永不覆盖。
 *
 * 布尔值只能表达"锁/不锁"，把"用户改过"与"系统生成过"压成同一档，
 * 于是自动标题要么覆盖用户名字、要么永远不再更新。
 */
export const sessionMetaStateSchema = z.object({
  title: z.string(),
  titleSource: z.enum(["default", "generated", "custom"]),
});

export type SessionMetaState = z.infer<typeof sessionMetaStateSchema>;

/**
 * 会话权限模式。
 *
 * 对齐 ZCode `ZCODE_AGENT_MODE_OPTIONS` 中属于权限轴的三档
 * （`build` / `guarded` / `yolo`）：
 * - 菜单里同时出现的 `plan` 是"先出计划"的工作方式，不是权限，Vela 尚无计划模式；
 * - `default` / `edit` 是 ZCode 的历史档位，新菜单已不展示，Vela 不引入。
 *
 * Vela 没有完整的规则引擎（AGENTS 已知偏离第 1 条），三档落在真实裁决上：
 * - `build`：需要授权的工具都询问（当前默认行为）；
 * - `guarded`：文件写入自动放行，命令执行仍询问（"有风险时询问"）；
 * - `yolo`：需要授权的调用全部放行。
 */
export const sessionPermissionModeSchema = z.enum(["build", "guarded", "yolo"]);

export type SessionPermissionMode = z.infer<typeof sessionPermissionModeSchema>;

/**
 * 上下文分项（照 ZCode `zcodeContextUsageBreakdownItemSchema`）。
 *
 * 按来源估算的字符数，只用于 UI 展示比例，不作为 token 账本。
 * Host 在每轮组装时按系统提示词 / 工具表 / 历史消息分别量长后写入。
 */
export const contextUsageBreakdownSourceSchema = z.enum([
  "messages",
  "system_prompt",
  "meta_user_context",
  "skills",
  "tool_prompt",
  "system_tool_schemas",
  "mcp_tool_schemas",
]);

export const contextUsageBreakdownItemSchema = z
  .object({
    source: contextUsageBreakdownSourceSchema,
    chars: z.number().int().nonnegative(),
  })
  .strict();

export type ContextUsageBreakdownItem = z.infer<
  typeof contextUsageBreakdownItemSchema
>;

/**
 * 用量。
 *
 * `contextWindow` 的 used/max 来自最近一轮 provider 回报与模型目录；
 * `breakdown` 按来源估算字符数（展示比例）；`cacheHitRate` 由累计
 * cacheRead/(cacheRead+cacheWrite) 派生。`cumulative` 按轮累计，
 * Host 重启后归零——它是展示事实，不是计费账本。
 */
export const sessionUsageStateSchema = z.object({
  contextWindow: z
    .object({
      usedTokens: z.number(),
      maxTokens: z.number(),
      autoCompactThresholdTokens: z.number().nullable(),
      windowSource: z.enum(["manual", "provider", "catalog", "estimate"]).optional(),
      estimated: z.boolean().optional(),
      compacting: z.boolean().optional(),
      breakdown: z.array(contextUsageBreakdownItemSchema).optional(),
      cacheHitRate: z.number().nullable().optional(),
    })
    .nullable(),
  cumulative: z.object({
    inputTokens: z.number(),
    outputTokens: z.number(),
    cacheReadTokens: z.number(),
    cacheWriteTokens: z.number(),
  }),
});

export type SessionUsageState = z.infer<typeof sessionUsageStateSchema>;

export function emptySessionUsage(): SessionUsageState {
  return {
    contextWindow: null,
    cumulative: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    },
  };
}

/**
 * 会话类型（照 ZCode `zcodeSessionKindSchema`；Vela 只用 interactive 与 subagent_child）。
 *
 * 必须先于 sessionSchema 声明：`.default()` 在模块求值时就读取它，
 * 放在后面会命中 TDZ（TS2448）。
 */
export const sessionKindSchema = z.enum([
  "interactive",
  "subagent_child",
  "workflow_child",
]);
export type SessionKind = z.infer<typeof sessionKindSchema>;

/**
 * auxiliary 会话判定（照 ZCode `isAuxiliarySessionKind` / `isReadonlyAgentSessionKind`）。
 * 子代理/工作流子会话对用户只读，且排除出普通任务列表与未读统计。
 */
export function isAuxiliarySessionKind(kind: string | undefined): boolean {
  return kind === "subagent_child" || kind === "workflow_child";
}
export function isReadonlyAgentSessionKind(kind: string | undefined): boolean {
  return isAuxiliarySessionKind(kind);
}

/**
 * 持久化与列表用的会话 DTO。
 *
 * 字段选择照 ZCode `sessionSummarySchema`：列表只需要 `phase` / `sessionEnded` /
 * `titleSource`，完整的 `control`（含 lastError、stopState）只出现在会话快照里。
 * 侧栏不该为了一个小圆点订阅整个控制面。
 */
export const sessionSchema = z
  .object({
    id: idSchema,
    projectId: idSchema,
    title: z.string(),
    titleSource: sessionMetaStateSchema.shape.titleSource,
    phase: sessionPhaseSchema,
    sessionEnded: z.boolean(),
    model: modelSelectionSchema.nullable(),
    /** 会话权限模式；旧会话由迁移回填为 `build`。 */
    permissionMode: sessionPermissionModeSchema,
    archived: z.boolean(),
    /** 置顶（侧栏任务置顶分区；迁移 0013 旧行默认 false）。 */
    pinned: z.boolean().default(false),
    /**
     * 未读标记时间（ZCode task meta `unreadAt`）：null = 已读。
     *
     * 用时间戳而不是布尔：未读视图按它排序，且右键「标记未读」重复触发时
     * 不应刷新已有标记（ZCode `baseTaskMeta?.unreadAt ?? Date.now()`）。
     */
    unreadAt: timestampSchema.nullable(),
    /** 会话类型（ZCode `zcodeSessionKindSchema`）；旧数据缺省 `interactive`。 */
    sessionKind: sessionKindSchema.default("interactive"),
    /** 直属父会话 id（subagent_child / workflow_child 用；普通会话为 null）。 */
    parentSessionId: idSchema.nullable().default(null),
    createdAt: timestampSchema,
    updatedAt: timestampSchema,
  })
  .strict();

export type Session = z.infer<typeof sessionSchema>;

/**
 * 会话列表变更。
 *
 * ZCode 的侧栏任务列表由 window-controller 帧驱动（`useGlobalTaskList`）；
 * Vela 没有 window-controller 这一层，列表的权威来源就是 Host 的会话仓储，
 * 因此把同一事实做成 ISessionService 的动态事件：
 * - `upserted`：新建 / 重命名 / 阶段变化 / 归档；
 * - `removed`：删除（软删除：列表移除，行与历史保留）。
 *
 * 携带 `projectId` 让客户端不必再查一次项目归属。
 */
export const sessionChangeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("upserted"), session: sessionSchema }),
  z.object({
    kind: z.literal("removed"),
    sessionId: idSchema,
    projectId: idSchema,
  }),
]);

export type SessionChange = z.infer<typeof sessionChangeSchema>;

/**
 * 归档会话永久删除预检（ZCode `v4SessionDeletionPreview` 的 Vela 子集）。
 *
 * ZCode 的预检带分叉 / 附件引用 / owned tree 清单，依赖 tasks-index 服务；
 * Vela 没有那些数据源，预检只回答"能不能删、删多少行、内容版本是多少"。
 * `revision` 与会话 `seq` 同源：执行时必须原样带回，预检后会话再有变化
 * 就拒绝（ZCode blockedReason `changed` 的执行端对应物）。
 */
export const sessionDeletionPreviewSchema = z
  .object({
    sessionId: idSchema,
    revision: z.string(),
    /** 将一并删除的会话行数（ZCode `deletedFiles` 的展示职责对应物）。 */
    rowCount: z.number().int().nonnegative(),
    blockedReason: z.enum(["running", "not-found", "not-archived"]).optional(),
  })
  .strict();

export type SessionDeletionPreview = z.infer<
  typeof sessionDeletionPreviewSchema
>;

export const sessionCreateInputSchema = z
  .object({
    projectId: idSchema,
    title: z.string().optional(),
    model: modelSelectionSchema.nullable().optional(),
  })
  .strict();

export type SessionCreateInput = z.infer<typeof sessionCreateInputSchema>;

export const sessionPatchInputSchema = z
  .object({
    sessionId: idSchema,
    title: z.string().min(1).optional(),
    archived: z.boolean().optional(),
    pinned: z.boolean().optional(),
    model: modelSelectionSchema.nullable().optional(),
    permissionMode: sessionPermissionModeSchema.optional(),
    /** true = 标记未读（已有 unreadAt 不刷新），false = 打开会话后清除。 */
    unread: z.boolean().optional(),
  })
  .strict();

export type SessionPatchInput = z.infer<typeof sessionPatchInputSchema>;

export const sessionListQuerySchema = z
  .object({
    projectId: idSchema.optional(),
    includeArchived: z.boolean().optional(),
  })
  .strict();

export type SessionListQuery = z.infer<typeof sessionListQuerySchema>;
