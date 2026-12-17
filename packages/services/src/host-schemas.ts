import { z } from "zod";
import {
  CHAT_ATTACHMENT_LIMITS,
  backgroundWorkTargetSchema,
  backgroundBashOutputSchema,
  listSessionSubagentsQuerySchema,
  listSessionSubagentsResultSchema,
  chatAttachmentRefSchema,
  permissionDecisionSchema,
  permissionOptionIdSchema,
  externalReadScopeSchema,
  permissionUpdateSchema,
  providerUpsertInputSchema,
  modelSelectionSchema,
  requestedDeliverySchema,
  sessionCreateInputSchema,
  sessionListQuerySchema,
  sessionPatchInputSchema,
  agentSendResultSchema,
  goalParamsSchema,
  gitChangesQuerySchema,
  gitChangesResultSchema,
  gitDiffQuerySchema,
} from "@vela/shared";

/**
 * 频道边界的运行期参数校验（从 `host.ts` 抽出：那里触到 600 行上限）。
 *
 * 照 ZCode 的分工：interface 负责编译期，Zod 负责运行期。
 * renderer 是不可信边界——只靠类型无法阻止被注入的脚本发送形状错误的请求。
 *
 * 这里是"每个服务方法接受什么形状"的唯一声明处：新增方法时只改这张表，
 * 不在 `createHost` 里散写 schema（散写必然漏，表现为调用被 Unknown key 拒绝
 * 而服务层其实已经支持）。
 */

export const id = z.string().min(1);

/** 变更类方法的统一返回值：Vela 在频道边界对结果也做 schema 校验。 */
export const okResult = z.object({ ok: z.literal(true) }).strict();

export const schemas = {
  empty: z.object({}).strict(),
  sessionFilter: z.object({ projectId: id.optional() }).strict(),
  sessionSubscription: z.object({ sessionId: id, fromSeq: z.number().int().nonnegative().optional() }).strict(),
  sessionTurn: z.object({ sessionId: id, turnId: id }).strict(),
  sessionRewind: z.object({ sessionId: id, turnId: id, resume: z.boolean().optional() }).strict(),
  sessionDeletion: z.object({ sessionId: id, revision: id, operationId: id }).strict(),
  fileImage: z.object({ rootPath: id, relativePath: id }).strict(),
  fileMedia: z.object({ rootPath: id, relativePath: id, maxBytes: z.number().int().positive().optional() }).strict(),
  fileSearch: z.object({ rootPath: id, query: z.string(), limit: z.number().int().positive().optional(), refresh: z.boolean().optional() }).strict(),
  skillsPrompt: z.object({ workspacePath: id, prompt: z.string() }).strict(),
  projectAdd: z
    .object({ rootPath: id, name: z.string().min(1).optional() })
    .strict(),
  projectUpdate: z
    .object({
      projectId: id,
      name: z.string().min(1).optional(),
      pinned: z.boolean().optional(),
    })
    .strict(),
  projectId: z.object({ projectId: id }).strict(),
  projectSelection: z
    .object({ projectId: id, sessionId: id.nullable().optional() })
    .strict(),
  projectSelectionResult: z
    .object({ projectId: id, sessionId: id.nullable() })
    .nullable(),

  // 会话输入直接复用 `@vela/shared` 的协议 schema：Host 手里再写一份，
  // 新增字段（例如 permissionMode）时就会漏掉 RPC 校验，表现为 UI 调用被
  // "Unrecognized key" 拒绝而服务层其实已经支持。
  sessionList: sessionListQuerySchema,
  sessionCreate: sessionCreateInputSchema,
  sessionPatch: sessionPatchInputSchema,
  sessionId: z.object({ sessionId: id }).strict(),

  agentSendResult: agentSendResultSchema,
  agentSend: z
    .object({
      sessionId: id,
      // 附件可脱离文本发送（ZCode 同款），空文本 + 附件的组合由 runtime 校验。
      text: z.string(),
      // ZCode `sendText.requestedDelivery`：修饰键发送只覆盖本次提交。
      requestedDelivery: requestedDeliverySchema.optional(),
      modelSelection: modelSelectionSchema.optional(),
      // 附件引用由 attachment.put 换得；Host 发送时按引用读回文件内容。
      attachments: z.array(chatAttachmentRefSchema).max(CHAT_ATTACHMENT_LIMITS.maxCount).optional(),
    })
    .strict(),
  agentEditQueued: z
    .object({ sessionId: id, queueItemId: id, text: z.string().min(1) })
    .strict(),
  agentReorderQueued: z
    .object({
      sessionId: id,
      queueItemId: id,
      beforeQueueItemId: id.nullable(),
    })
    .strict(),
  agentQueueItem: z.object({ sessionId: id, queueItemId: id }).strict(),
  agentAutoDrain: z.object({ sessionId: id, autoDrain: z.boolean() }).strict(),
  compact: { params: z.object({ sessionId: id }).strict(), result: z.object({ compacted: z.boolean() }).strict() },
  backgroundWork: {
    listSessionSubagents: { params: listSessionSubagentsQuerySchema, result: listSessionSubagentsResultSchema },
    readBackgroundBashOutput: { params: backgroundWorkTargetSchema, result: backgroundBashOutputSchema },
    cancelBackgroundWork: { params: backgroundWorkTargetSchema, result: z.object({ stopped: z.boolean() }).strict() },
  },
  /**
   * 停止子代理（ZCode `stopSubagent`）：`executionId` 必填——
   * 它是防"迟到停止停掉恢复后新执行"的唯一凭据，缺失即无法安全执行。
   */
  agentStopSubagent: z
    .object({ sessionId: id, taskId: id, executionId: id })
    .strict(),
  revokeExternalRead: z.object({ sessionId: id, scope: externalReadScopeSchema }).strict(),
  externalReadGrants: z.array(externalReadScopeSchema),
  agentPermission: z
    .object({
      sessionId: id,
      interactionId: id,
      decision: permissionDecisionSchema,
      optionId: permissionOptionIdSchema.optional(),
      sessionPermissionUpdates: z.array(permissionUpdateSchema).optional(),
    })
    .strict(),
  // 目标管理直接复用 shared 协议 schema（与 sessionList 同纪律：不得在 Host
  // 再写一份，漏字段会表现为 UI 调用被 Unknown key 拒绝）。
  agentGoal: goalParamsSchema,

  providerUpsert: providerUpsertInputSchema,
  providerId: z.object({ providerId: id }).strict(),
  // 首选模型偏好（审计 A2）：value 是 ModelSelection JSON 字符串或 null（清除）。
  preferredModel: z
    .object({ value: z.string().min(1).max(4096).nullable() })
    .strict(),

  fileReaddir: z
    .object({
      rootPath: id,
      relativePath: z.string(),
      includeHidden: z.boolean().optional(),
    })
    .strict(),
  fileText: z
    .object({
      rootPath: id,
      relativePath: z.string().min(1),
      offset: z.number().int().nonnegative().optional(),
      length: z.number().int().positive().optional(),
    })
    .strict(),
  fileListWorkspace: z
    .object({ rootPath: id, limit: z.number().int().positive().optional() })
    .strict(),

  attachmentPut: z
    .object({
      name: z.string().min(1),
      mediaType: z.string(),
      dataBase64: z.string().min(1),
    })
    .strict(),
  attachmentRead: z
    .object({ attachmentId: id, mediaType: z.string().min(1) })
    .strict(),

  gitStatus: z.object({ rootPath: id }).strict(),
  gitChanges: { params: gitChangesQuerySchema, result: gitChangesResultSchema },
  gitDiff: gitDiffQuerySchema,

  terminalCreate: z
    .object({
      rootPath: id,
      cols: z.number().int().positive(),
      rows: z.number().int().positive(),
    })
    .strict(),
  terminalWrite: z.object({ terminalId: id, data: z.string() }).strict(),
  terminalResize: z
    .object({
      terminalId: id,
      cols: z.number().int().positive(),
      rows: z.number().int().positive(),
    })
    .strict(),
  terminalId: z.object({ terminalId: id }).strict(),

  skillsList: z.object({ workspacePath: id }).strict(),
  skillsSetEnabled: z
    .object({ workspacePath: id, skillId: id, enabled: z.boolean() })
    .strict(),

  subagentsList: z.object({ workspacePath: z.string() }).strict(),
  subagentsSetEnabled: z
    .object({ agentId: id, enabled: z.boolean() })
    .strict(),

  // 模型能力目录（models.dev 快照）：无参查询。
  modelsCatalogList: z.object({}).strict(),
  modelsCatalogRefresh: z.object({}).strict(),

  // 插件市场总览：workspacePath 必填（与 skills/subagents 同纪律）。
  pluginsOverview: z.object({ workspacePath: id }).strict(),
  // 插件市场管理/安装：参数形状直接复用 shared 的协议 schema（与 sessionList 同纪律，
  // 不在 Host 再写一份，漏字段会表现为 UI 调用被 Unknown key 拒绝）。
  pluginsAddMarketplace: z.object({ workspacePath: id, source: z.string().min(1) }).strict(),
  pluginsRemoveMarketplace: z.object({ workspacePath: id, marketplace: id }).strict(),
  pluginsUpdateMarketplace: z.object({ workspacePath: id, marketplace: id.optional() }).strict(),
  pluginsMutation: z.object({
    workspacePath: id,
    pluginName: id,
    marketplace: id,
    scope: z.enum(["workspace", "user"]).optional(),
  }).strict(),
  pluginsSetEnabled: z.object({
    workspacePath: id,
    pluginName: id,
    marketplace: id,
    scope: z.enum(["workspace", "user"]).optional(),
    nativeScope: z.enum(["user", "project", "local"]).optional(),
    enabled: z.boolean(),
  }).strict(),
} as const;
