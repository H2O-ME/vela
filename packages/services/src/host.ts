import { openDatabase } from "@vela/db";
import { createProvider, providerPresets } from "@vela/provider";
import { ChannelServer, RpcPeer, type Transport } from "@vela/rpc";
import {
  agentCreateParamsSchema,
  agentDeleteParamsSchema,
  agentsListResultSchema,
  agentSummarySchema,
  agentUpdateParamsSchema,
  chatAttachmentRefSchema,
  displayConversationRowSchema,
  mcpServerConfigSchema,
  modelSelectionSchema,
  permissionDecisionSchema,
  permissionUpdateSchema,
  projectSchema,
  providerModelSchema,
  providerViewSchema,
  requestedDeliverySchema,
  rowsRangeQuerySchema,
  rowsRangeResultSchema,
  sessionCreateInputSchema,
  sessionListQuerySchema,
  sessionPatchInputSchema,
  sessionSchema,
  skillsListResultSchema,
  ServiceChannels,
} from "@vela/shared";
import { z } from "zod";
import { homedir } from "node:os";
import { join } from "node:path";
import { IAgentService } from "#src/agent/contract.js";
import { AgentService } from "#src/agent/agent.js";
import { IAppService } from "#src/app/contract.js";
import { AppServiceImpl } from "#src/app/service.js";
import { IAttachmentService } from "#src/attachment/contract.js";
import { AttachmentService } from "#src/attachment/service.js";
import { AttachmentStore } from "#src/attachment-store.js";
import { IFileService } from "#src/file/contract.js";
import { FileService } from "#src/file/service.js";
import { IGitService } from "#src/git/contract.js";
import { GitServiceImpl } from "#src/git/service.js";
import { IMcpService } from "#src/mcp/service.js";
import { McpServiceImpl } from "#src/mcp/impl.js";
import { IProjectService } from "#src/project/contract.js";
import { ProjectService } from "#src/project/service.js";
import { IProviderService } from "#src/provider/contract.js";
import { ProviderService } from "#src/provider/service.js";
import { ISessionService } from "#src/session/contract.js";
import { SessionService } from "#src/session/service.js";
import { ISkillsService } from "#src/skills/contract.js";
import { createSkillsService } from "#src/skills/service.js";
import { createRuntimeSkillsAnnouncer } from "#src/skills/announcement.js";
import { createRuntimeAgentListingAnnouncer } from "#src/subagent/listing.js";
import { listAgentProfiles } from "#src/subagent/profiles.js";
import { ISubagentsService } from "#src/subagent/contract.js";
import { createSubagentWiring } from "#src/subagent/wiring.js";
import { SubagentService } from "#src/subagent/service.js";
import { ITerminalService } from "#src/terminal/contract.js";
import { TerminalServiceImpl } from "#src/terminal/service.js";
import { ServiceCollection } from "#src/collection.js";
import type { IServiceAccessor } from "#src/accessor.js";
import { ProjectRepository } from "#src/project-repository.js";
import { SessionRepository } from "#src/session-repository.js";
import { SessionRuntime } from "#src/session-runtime.js";
import { ProviderRepository, SecretBox } from "#src/provider-repository.js";
import { FileSystemService } from "#src/filesystem-service.js";
import { GitService } from "#src/git-service.js";
import { TerminalService } from "#src/terminal-service.js";
import { loadOrCreateSecret, resolveAppPaths } from "#src/app-paths.js";
import { createServiceLogger } from "#src/service-logger.js";
import { McpAdapter } from "#src/mcp-adapter.js";
import { loadMcpConfig } from "#src/mcp-config.js";

/**
 * Host：把仓储、运行时与协议装配成一个可运行的 RPC 端点。
 *
 * 分层照 ZCode 的 window host：
 *
 *   ChannelServer     ← 只懂频道路由（rpc.call / rpc.listen）
 *   ServiceCollection ← 登记服务并按 descriptor 频道名暴露（含参数校验）
 *   Service           ← 只懂业务编排，不认识 rpc
 *   Repository        ← 只懂 SQL 与行映射
 *
 * Agent 运行时因此可以脱离 Electron、脱离 RPC 单独测试；
 * 换传输（MessagePort → WebSocket）不需要改任何业务代码。
 */

export interface HostOptions {
  userDataDir: string;
  version: string;
  platform: string;
  /**
   * 用户主目录（技能发现要扫 `~/.zcode/skills` 与 `~/.agents/skills`）。
   *
   * 不直接用 `os.homedir()`：Host 由 Electron 主进程装配，测试要能把它指到
   * 临时目录；写在 options 里也避免服务层自己读环境（`domain` 不许有 IO）。
   */
  homeDirectory?: string;
}

export interface VelaHost {
  peer: RpcPeer;
  channelServer: ChannelServer;
  services: IServiceAccessor;
  collection: ServiceCollection;
  /**
   * 为新的传输附加一条 RPC 连接（renderer reload / macOS 重开窗口）。
   *
   * 服务集合、运行时、数据库只构造一次；每次 attach 新建一条 RpcPeer +
   * ChannelServer 并复用同一个集合暴露（ZCode `AttachServicePort` 同语义）。
   * 旧连接的订阅在 peer 关闭时由 ChannelServer 自动释放，不需要在这里手动解绑。
   */
  attachTransport(transport: Transport): {
    peer: RpcPeer;
    channelServer: ChannelServer;
  };
  dispose(): void;
}

// ---------------------------------------------------------------------------
// 参数校验 schema
//
// 照 ZCode 的分工：interface 负责编译期，Zod 负责运行期。
// renderer 是不可信边界——只靠类型无法阻止被注入的脚本发送形状错误的请求。
// ---------------------------------------------------------------------------

const id = z.string().min(1);
const okResult = z.object({ ok: z.literal(true) }).strict();

const schemas = {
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
      baseUrl: z.string().nullable().optional(),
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
} as const;

export const hostSchemas = { okResult } as const;

// ---------------------------------------------------------------------------

export async function createHost(
  transport: Transport,
  options: HostOptions,
): Promise<VelaHost> {
  const paths = resolveAppPaths(options.userDataDir);
  const secret = loadOrCreateSecret(paths);
  const database = await openDatabase(paths.databaseFile);

  const projectsRepo = new ProjectRepository(database.db, database.sqlite);
  const sessionsRepo = new SessionRepository(database.db, database.sqlite);
  const providersRepo = new ProviderRepository(
    database.sqlite,
    new SecretBox(secret),
  );
  providersRepo.seedDefaults(providerPresets);

  // 上次进程可能被强杀，数据库里残留 running/prewarming：
  // 不在这里收口，UI 会显示一个永远不会结束的会话。
  sessionsRepo.resetInterruptedStatuses();

  const hostLogger = createServiceLogger("vela-host");

  // 一条 RPC 连接 = 一个 RpcPeer + 一个 ChannelServer；服务集合可被多条连接
  // 复用（renderer reload 时旧连接关闭、新连接 attach，运行中的会话不丢）。
  const rpcAttachments: Array<{ peer: RpcPeer; channelServer: ChannelServer }> =
    [];
  const attachTransport = (nextTransport: Transport) => {
    const peer = new RpcPeer(nextTransport, {
      onError: (error, context) => {
        // Host 侧错误只出现在主进程日志里；不把堆栈经 RPC 回传 renderer，
        // 避免泄漏本地路径等内部信息。
        hostLogger.error("rpc error", {
          method: context.method ?? "(unknown)",
          message: error instanceof Error ? error.message : String(error),
        });
      },
    });
    const channelServer = new ChannelServer(peer, "local");
    collection.exposeOnChannelServer(channelServer);
    // RPC Initialize 握手（ZCode ResponseType.Initialize）：注册全部频道后才发
    // `rpc.ready`，客户端的 call/listen 在此之前排队，启动竞态就此消灭。
    channelServer.ready();
    const attachment = { peer, channelServer };
    rpcAttachments.push(attachment);
    peer.onDidClose(() => {
      const index = rpcAttachments.indexOf(attachment);
      if (index >= 0) rpcAttachments.splice(index, 1);
    });
    return attachment;
  };

  const filesystem = new FileSystemService();
  const git = new GitService();
  const terminal = new TerminalService();
  // 附件文件本体与数据库分离存放：行里只留元数据，历史水合时按需读回。
  const attachments = new AttachmentStore(paths.attachmentsDir);

  // MCP：配置是权威来源，启动时连接一次。
  // 单个服务器失败不会拖垮 Host —— 适配器把它记成 failed 状态，其余服务器照常工作。
  const mcpConfig = loadMcpConfig(paths.mcpFile);
  if (mcpConfig.error) {
    hostLogger.warn("mcp config invalid", { error: mcpConfig.error });
  }
  const mcpLogger = createServiceLogger("vela-mcp");
  const mcp = new McpAdapter({
    // 适配器内部按白名单过滤，Host 只交出自己的环境；不把整个 process.env
    // 直接塞进子进程（与 bash 工具同一套边界）。
    env: process.env,
    logger: {
      info: (message, data) => mcpLogger.info(message, data),
      warn: (message, data) => mcpLogger.warn(message, data),
    },
  });
  await mcp.connectConfiguredServers(mcpConfig.servers);

  // 技能服务与 `SkillPort` 一起构造（端口依赖服务的发现逻辑，
  // 分开构造会让设置页与 Skill 工具看到不同技能集）。
  const userHomeDirectory = options.homeDirectory ?? homedir();
  const skills = createSkillsService({
    homeDirectory: userHomeDirectory,
    stateFilePath: paths.skillsStateFile,
  });

  // 技能清单公告：装配期只决定"公告什么"，落行能力由 runtime 在构造时注入。
  const skillsListingAnnouncer = createRuntimeSkillsAnnouncer({
    skillPortEnabled: true,
    listSkills: async (rootPath) =>
      (await skills.service.list({ workspacePath: rootPath })).skills
        .filter((skill) => skill.enabled)
        .map((skill) => ({
          name: skill.name,
          description: skill.description,
          path: skill.path,
        })),
    logger: createServiceLogger("vela-skills"),
    resolveRootPath: (sessionId) => {
      const session = sessionsRepo.findById(sessionId);
      if (!session) return null;
      return projectsRepo.findById(session.projectId)?.rootPath ?? null;
    },
  });

  // 子代理 runner：与 SkillPort 同构的端口注入（ZCode `subagent.enabled` 门控，
  // 没有 runner 就不暴露 Agent/Task）。runner 需要 runtime 跑 child 整轮，
  // runtime 又需要 runner 的工具端口——构造环照 ZCode 的 runtime 工厂互引，
  // 用"先构造 runner、runtime 就绪后 bindRuntime"打破。
  // 目录与 profile 来源的装配细节见 `subagent/wiring.ts`。
  const subagentWiring = createSubagentWiring({
    homeDirectory: userHomeDirectory,
  });
  const subagentsService = subagentWiring.service;
  const subagentService = new SubagentService({
    sessions: sessionsRepo,
    agentsDir: paths.agentsOutputDir,
    listProfiles: subagentWiring.listRuntimeProfiles,
  });
  // Agent 类型清单公告（ZCode subagent/listing.ts 的装配侧）。
  //
  // 清单是**内建常量**，与 ZCode 的差异已记入 AGENTS.md：ZCode 的公告来自
  // 运行期 `AgentDefinitionsSnapshot.activeAgents`（含用户/插件 profile），
  // 而公告发生在每轮请求收集阶段的**同步**路径上；Vela 的 profile 在磁盘上，
  // 同步读盘会阻塞开轮。用户自定义 profile 仍可被 `subagent_type` 选中
  // （runner 走异步 list），只是不会出现在这条"可用类型"公告里。
  const agentListingAnnouncer = createRuntimeAgentListingAnnouncer({
    subagentEnabled: true,
    listProfiles: listAgentProfiles,
    logger: createServiceLogger("vela-subagent"),
  });
  const runtime = new SessionRuntime({
    sessions: sessionsRepo,
    projects: projectsRepo,
    createProvider: (input) => createProvider(input),
    resolveProviderConfig: (providerId) =>
      providersRepo.resolveConfig(providerId),
    resolveContextWindow: (model) =>
      providersRepo.findModel(model.providerId, model.modelId)?.contextWindow ??
      null,
    attachmentReader: attachments,
    mcp,
    skills: {
      port: skills.skillPort,
      announcerFactory: skillsListingAnnouncer,
    },
    subagentPort: subagentService,
    subagent: { announcerFactory: agentListingAnnouncer },
  });
  subagentService.bindRuntime(runtime);
  // 完成通知注入父会话（ZCode `enqueueParentTaskNotification` → runtime command
  // queue 的 `task-notification` 命令；Vela 对应 `enqueueBackgroundResult`）。
  subagentService.onCompletion((notification) => {
    runtime.enqueueBackgroundResult(notification.parentSessionId, notification.text);
  });

  const collection = new ServiceCollection()
    .register(ISkillsService, skills.service, {
      list: { params: schemas.skillsList, result: skillsListResultSchema },
      setEnabled: { params: schemas.skillsSetEnabled, result: okResult },
    })
    .register(ISubagentsService, subagentsService, {
      list: { params: schemas.subagentsList, result: agentsListResultSchema },
      setEnabled: {
        params: schemas.subagentsSetEnabled,
        result: okResult,
      },
      setBuiltInModelOverride: {
        params: z
          .object({
            agentName: z.enum(["general-purpose", "Explore"]),
            modelSelection: modelSelectionSchema.optional(),
          })
          .strict(),
        result: okResult,
      },
      createAgent: {
        params: agentCreateParamsSchema,
        result: z.object({ agent: agentSummarySchema }).strict(),
      },
      updateAgent: {
        params: agentUpdateParamsSchema,
        result: z.object({ agent: agentSummarySchema }).strict(),
      },
      deleteAgent: { params: agentDeleteParamsSchema, result: okResult },
    })
    .register(IProjectService, new ProjectService(projectsRepo), {
      list: { result: z.array(projectSchema) },
      add: { params: schemas.projectAdd, result: projectSchema },
      update: { params: schemas.projectUpdate, result: projectSchema },
      remove: { params: schemas.projectId, result: okResult },
      open: { params: schemas.projectId, result: projectSchema },
    })
    .register(ISessionService, new SessionService(sessionsRepo, runtime), {
      list: { params: schemas.sessionList, result: z.array(sessionSchema) },
      create: { params: schemas.sessionCreate, result: sessionSchema },
      patch: { params: schemas.sessionPatch, result: sessionSchema },
      remove: { params: schemas.sessionId, result: okResult },
      rows: {
        params: schemas.sessionId,
        result: z.array(displayConversationRowSchema),
      },
      rowsRange: {
        params: rowsRangeQuerySchema,
        result: rowsRangeResultSchema,
      },
    })
    .register(IAgentService, new AgentService(runtime), {
      send: { params: schemas.agentSend, result: okResult },
      cancel: { params: schemas.sessionId, result: okResult },
      compact: {
        params: schemas.sessionId,
        result: z.object({ compacted: z.boolean() }).strict(),
      },
      removeQueued: { params: schemas.agentQueueItem, result: okResult },
      editQueued: { params: schemas.agentEditQueued, result: okResult },
      reorderQueued: { params: schemas.agentReorderQueued, result: okResult },
      sendQueuedNow: { params: schemas.agentQueueItem, result: okResult },
      setAutoDrain: { params: schemas.agentAutoDrain, result: okResult },
      respondPermission: { params: schemas.agentPermission, result: okResult },
    })
    .register(IMcpService, new McpServiceImpl(paths.mcpFile, mcp), {
      list: {},
      save: {
        params: z
          .object({
            servers: z.record(z.string().min(1), mcpServerConfigSchema),
          })
          .strict(),
      },
    })
    .register(IProviderService, new ProviderService(providersRepo), {
      list: { result: z.array(providerViewSchema) },
      upsert: { params: schemas.providerUpsert, result: providerViewSchema },
      remove: { params: schemas.providerId, result: okResult },
    })
    .register(IFileService, new FileService(filesystem), {
      readdir: { params: schemas.fileReaddir },
      readTextFile: { params: schemas.fileText },
      listWorkspaceFiles: { params: schemas.fileListWorkspace },
    })
    .register(IAttachmentService, new AttachmentService(attachments), {
      put: { params: schemas.attachmentPut, result: chatAttachmentRefSchema },
      read: { params: schemas.attachmentRead },
    })
    .register(IGitService, new GitServiceImpl(git), {
      status: { params: schemas.gitStatus },
      diff: { params: schemas.gitDiff },
    })
    .register(ITerminalService, new TerminalServiceImpl(terminal), {
      create: { params: schemas.terminalCreate },
      write: { params: schemas.terminalWrite, result: okResult },
      resize: { params: schemas.terminalResize, result: okResult },
      dispose: { params: schemas.terminalId, result: okResult },
    })
    .register(
      IAppService,
      new AppServiceImpl(options.version, options.platform, paths.userDataDir),
    );

  const initial = attachTransport(transport);
  const { peer, channelServer } = initial;

  // 权限提示不再需要 Host 级接线：它是会话状态（`pendingInteractions`），
  // 由 runtime 通过 `state.updated` 推送，重连后也从快照恢复。
  // 原先的 `permission.request` 反向请求 / `permission.dismiss` 通知已删除。

  const services: IServiceAccessor = {
    projectService: collection.get(IProjectService),
    sessionService: collection.get(ISessionService),
    agentService: collection.get(IAgentService),
    providerService: collection.get(IProviderService),
    fileService: collection.get(IFileService),
    attachmentService: collection.get(IAttachmentService),
    gitService: collection.get(IGitService),
    terminalService: collection.get(ITerminalService),
    appService: collection.get(IAppService),
    mcpService: collection.get(IMcpService),
    skillsService: collection.get(ISkillsService),
    subagentsService: collection.get(ISubagentsService),
  };

  // 频道集合与 accessor 必须一一对应：漏接一个服务会在启动时就暴露，
  // 而不是等某次调用才发现 method not found。
  assertChannelsCoverAccessor(collection, services);

  return {
    peer,
    channelServer,
    services,
    collection,
    attachTransport,
    dispose: () => {
      // 先收子代理（ZCode 正常关闭统一停止后台 Agent），再停 runtime 轮次。
      void subagentService.close();
      runtime.dispose();
      terminal.disposeAll();
      void mcp.close();
      for (const attachment of rpcAttachments) {
        attachment.channelServer.dispose();
        attachment.peer.dispose();
      }
      database.close();
    },
  };
}

function assertChannelsCoverAccessor(
  collection: ServiceCollection,
  services: IServiceAccessor,
): void {
  const channels = new Set(collection.channelNames());
  const expected = new Set(
    Object.keys(ServiceChannels).map((key) => {
      const channel = ServiceChannels[key as keyof typeof ServiceChannels];
      return channel;
    }),
  );

  for (const channel of channels) {
    if (!expected.has(channel as never)) {
      throw new Error("Service registered on undeclared channel: " + channel);
    }
  }

  const accessorCount = Object.keys(services).length;
  if (channels.size !== accessorCount) {
    throw new Error(
      "Channel/accessor mismatch: " +
        String(channels.size) +
        " channels vs " +
        String(accessorCount) +
        " accessor entries",
    );
  }
}
