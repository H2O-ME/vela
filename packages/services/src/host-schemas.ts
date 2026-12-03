import { z } from "zod";
import {
  chatAttachmentRefSchema,
  checkEndpointUrl,
  permissionDecisionSchema,
  permissionUpdateSchema,
  providerModelSchema,
  requestedDeliverySchema,
  sessionCreateInputSchema,
  sessionListQuerySchema,
  sessionPatchInputSchema,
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

  // 会话输入直接复用 `@vela/shared` 的协议 schema：Host 手里再写一份，
  // 新增字段（例如 permissionMode）时就会漏掉 RPC 校验，表现为 UI 调用被
  // "Unrecognized key" 拒绝而服务层其实已经支持。
  sessionList: sessionListQuerySchema,
  sessionCreate: sessionCreateInputSchema,
  sessionPatch: sessionPatchInputSchema,
  sessionId: z.object({ sessionId: id }).strict(),

  agentSend: z
    .object({
      sessionId: id,
      // 附件可脱离文本发送（ZCode 同款），空文本 + 附件的组合由 runtime 校验。
      text: z.string(),
      // ZCode `sendText.requestedDelivery`：修饰键发送只覆盖本次提交。
      requestedDelivery: requestedDeliverySchema.optional(),
      // 附件引用由 attachment.put 换得；Host 发送时按引用读回文件内容。
      attachments: z.array(chatAttachmentRefSchema).optional(),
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
  /**
   * 停止子代理（ZCode `stopSubagent`）：`executionId` 必填——
   * 它是防"迟到停止停掉恢复后新执行"的唯一凭据，缺失即无法安全执行。
   */
  agentStopSubagent: z
    .object({ sessionId: id, taskId: id, executionId: id })
    .strict(),
  agentPermission: z
    .object({
      sessionId: id,
      interactionId: id,
      decision: permissionDecisionSchema,
      sessionPermissionUpdates: z.array(permissionUpdateSchema).optional(),
    })
    .strict(),

  providerUpsert: z
    .object({
      id: id.optional(),
      name: z.string().min(1),
      kind: z.string().min(1),
      // 与 `providerUpsertInputSchema` 同一条校验：频道边界是 renderer
      // 不可信的那一侧，不能只靠 UI 表单拦。仅 http(s)、不得内嵌凭据；
      // 环回与私网放行（本地推理服务是一等场景）。
      baseUrl: z
        .string()
        .superRefine((value, ctx) => {
          if (value.trim().length === 0) return;
          const checked = checkEndpointUrl(value);
          if (checked.ok) return;
          ctx.addIssue({
            code: "custom",
            message:
              checked.error === "unsupported_protocol"
                ? "Base URL 必须以 http:// 或 https:// 开头"
                : checked.error === "credentials"
                  ? "请不要把账号密码写进 Base URL，密钥请填在 API Key 字段"
                  : "Base URL 格式不正确",
          });
        })
        .nullable()
        .optional(),
      apiKey: z.string().optional(),
      models: z.array(providerModelSchema).optional(),
      enabled: z.boolean().optional(),
    })
    .strict(),
  providerId: z.object({ providerId: id }).strict(),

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
      mediaType: z.string().min(1),
      dataBase64: z.string().min(1),
    })
    .strict(),
  attachmentRead: z
    .object({ attachmentId: id, mediaType: z.string().min(1) })
    .strict(),

  gitStatus: z.object({ rootPath: id }).strict(),
  gitDiff: z.object({ rootPath: id, path: z.string().optional() }).strict(),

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
} as const;
