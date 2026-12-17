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
  cloudModelSetupInputSchema,
  cloudModelSetupResultSchema,
  displayConversationRowSchema,
  goalResultSchema,
  mcpServerConfigSchema,
  modelSelectionSchema,
  providerDiscoveryInputSchema,
  providerDiscoveryResultSchema,
  projectSchema,
  providerViewSchema,
  rowsRangeQuerySchema,
  rowsRangeResultSchema,
  sessionSchema,
  skillsListResultSchema,
  modelsCatalogStateSchema,
  workspacePresentationSchema,
  pluginReferenceCatalogResultSchema,
  pluginsMutationResultSchema,
  pluginsOverviewResultSchema,
  ServiceChannels,
} from "@vela/shared";
import { z } from "zod";
import { okResult, schemas } from "./host-schemas.js";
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
import { IModelsCatalogService } from "#src/models-catalog/contract.js";
import { createModelsCatalogService } from "#src/models-catalog/service.js";
import { ISkillsService } from "#src/skills/contract.js";
import { createSkillsService } from "#src/skills/service.js";
import { createRuntimeSkillsAnnouncer } from "#src/skills/announcement.js";
import { createRuntimeAgentListingAnnouncer } from "#src/subagent/listing.js";
import { ISubagentsService } from "#src/subagent/contract.js";
import { createSubagentWiring } from "#src/subagent/wiring.js";
import { SubagentService } from "#src/subagent/service.js";
import { createSubagentStopWiring } from "#src/subagent/stop-wiring.js";
import { IPluginsService } from "#src/plugins/contract.js";
import { createPluginsService } from "#src/plugins/service.js";
import { ITerminalService } from "#src/terminal/contract.js";
import { TerminalServiceImpl } from "#src/terminal/service.js";
import { ServiceCollection } from "#src/collection.js";
import type { IServiceAccessor } from "#src/accessor.js";
import { ProjectRepository } from "#src/project-repository.js";
import { SessionRepository } from "#src/session-repository.js";
import { SessionRuntime } from "#src/session-runtime.js";
import { ProviderRepository } from "#src/provider-repository.js";
import { FileSystemService } from "#src/filesystem-service.js";
import { GitService } from "#src/git-service.js";
import { TerminalService } from "#src/terminal-service.js";
import { ensureUserDataDir, resolveAppPaths } from "#src/app-paths.js";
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
  dispose(): Promise<void>;
}

/** 变更类方法的统一返回值（频道边界对结果也做校验）。 */
export const hostSchemas = { okResult } as const;

export async function createHost(
  transport: Transport,
  options: HostOptions,
): Promise<VelaHost> {
  const paths = resolveAppPaths(options.userDataDir);
  ensureUserDataDir(paths);
  const database = await openDatabase(paths.databaseFile);

  const projectsRepo = new ProjectRepository(database.db, database.sqlite);
  const sessionsRepo = new SessionRepository(database.db, database.sqlite);
  const providersRepo = ProviderRepository.open(database.sqlite, paths);
  providersRepo.seedDefaults(providerPresets);
  const catalog = createModelsCatalogService({
    cacheFilePath: join(paths.userDataDir, "models-catalog.json"),
    onLoaded: (entries) => providersRepo.applyCatalog(entries),
  });
  await catalog.restoreCache();

  // 上次进程可能被强杀，数据库里残留 running/prewarming：
  // 不在这里收口，UI 会显示一个永远不会结束的会话。
  await sessionsRepo.fileCheckpoints.recoverInterruptedWrites();
  sessionsRepo.resetInterruptedStatuses();
  // goal 跑动收口：残留 activeRunStartedAt 只证明「曾经在跑」，按 paused
  // 收口——显式 `/goal resume` 才能再续（ZCode 冷恢复同规则）。
  sessionsRepo.goals.recoverInterruptedRuns();

  const hostLogger = createServiceLogger("vela-host");

  // 一条 RPC 连接 = 一个 RpcPeer + 一个 ChannelServer；服务集合可被多条连接
  // 复用（renderer reload 时旧连接关闭、新连接 attach，运行中的会话不丢）。
  const rpcAttachments: Array<{ peer: RpcPeer; channelServer: ChannelServer }> =
    [];
  const connectionTerminals = new Set<TerminalService>();
  const attachTransport = (nextTransport: Transport, connectionTerminal = new TerminalService()) => {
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
    connectionTerminals.add(connectionTerminal);
    collection.exposeOnChannelServer(channelServer, new Map([
      [ITerminalService.channelName, new TerminalServiceImpl(connectionTerminal)],
    ]));
    // RPC Initialize 握手（ZCode ResponseType.Initialize）：注册全部频道后才发
    // `rpc.ready`，客户端的 call/listen 在此之前排队，启动竞态就此消灭。
    channelServer.ready();
    const attachment = { peer, channelServer };
    rpcAttachments.push(attachment);
    peer.onDidClose(() => {
      void connectionTerminal.disposeAll().finally(() => connectionTerminals.delete(connectionTerminal));
      const index = rpcAttachments.indexOf(attachment);
      if (index >= 0) rpcAttachments.splice(index, 1);
    });
    return attachment;
  };

  const filesystem = new FileSystemService();
  const fileService = new FileService(filesystem);
  const git = new GitService();
  const terminal = new TerminalService();
  const attachments = new AttachmentStore(paths.attachmentsDir);

  // MCP 配置是权威来源，启动时连接一次；单个服务器失败只记 failed，不拖垮 Host。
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
  // 桌面启动不依赖外部 MCP 的握手速度，设置页可直接读取 connecting 状态。
  const initialMcpConnection = mcp.connectConfiguredServers(mcpConfig.servers).catch((error: unknown) => {
    mcpLogger.warn("initial MCP connection interrupted", { error: String(error) });
  });

  // 插件服务先构造（技能发现要读它的启用投影；见下方 extraSkillRoots 注入）。
  const pluginsServiceImpl = createPluginsService({
    pluginsDir: paths.pluginsDir,
    cliConfigFile: paths.cliConfigFile,
    homeDirectory: options.homeDirectory ?? homedir(),
  });
  const userHomeDirectory = options.homeDirectory ?? homedir();

  // 技能服务与 `SkillPort` 一起构造（端口依赖服务的发现逻辑，
  // 分开构造会让设置页与 Skill 工具看到不同技能集）。
  const skills = createSkillsService({
    homeDirectory: userHomeDirectory,
    stateFilePath: paths.skillsStateFile,
    extraSkillRoots: async () => {
      const projections = await pluginsServiceImpl.listEnabledPluginProjections();
      return projections.flatMap((projection) => projection.skillRoots);
    },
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
    workspaceRoots: () => projectsRepo.list().map((project) => project.rootPath),
  });
  const subagentsService = subagentWiring.service;
  const subagentService = new SubagentService({
    sessions: sessionsRepo,
    agentsDir: paths.agentsOutputDir,
    listProfiles: subagentWiring.listRuntimeProfiles,
  });
  // Agent 类型清单公告（ZCode subagent/listing.ts 的装配侧）。
  //
  // 公告源是运行期动态快照（内置 + 用户 + 项目 profile，审计 TOP 1 已修复）：
  // 与 SubagentService 的 runner 解析同源（listRuntimeProfiles），
  // 用户在设置页新建的自定义 profile 开轮即公告、模型立刻可派。此前用内建
  // 常量两项，自定义 profile「建了用不了」。
  const agentListingAnnouncer = createRuntimeAgentListingAnnouncer({
    subagentEnabled: true,
    listProfiles: (workspacePath) => subagentWiring.listRuntimeProfiles(workspacePath),
    logger: createServiceLogger("vela-subagent"),
  });
  const runtime = new SessionRuntime({
    sessions: sessionsRepo,
    projects: projectsRepo,
    createProvider: (input) => createProvider(input),
    resolveProviderConfig: (providerId, modelId) =>
      providersRepo.resolveConfig(providerId, modelId),
    resolveModelLimits: (model) => providersRepo.resolveModelLimits(model.providerId, model.modelId),
    attachmentReader: attachments,
    mcp,
    skills: {
      port: skills.skillPort,
      buildPromptContext: skills.service.buildPromptContext,
      announcerFactory: skillsListingAnnouncer,
    },
    subagentPort: subagentService,
    subagent: { announcerFactory: agentListingAnnouncer },
    // 用户从状态面板停止子代理（ZCode `stopSubagent` 命令）。
    // 代次校验在 runner 内部：过期请求返回原快照，不会停掉恢复后的新执行。
    stopSubagent: createSubagentStopWiring(subagentService).stopSubagent,
    homeDirectory: userHomeDirectory,
    // 启用插件的自定义命令根：与斜杠目录发现同源（listEnabledPluginCommandRoots）。
    pluginCommandRoots: () => pluginsServiceImpl.listEnabledPluginCommandRoots(),
  });
  const providerUpdates = providersRepo.onDidChange((change) => runtime.refreshProviderContexts(
    change.kind === "upserted" ? change.provider.id : change.providerId,
  ));
  await runtime.recoverInterruptedRewinds();
  // 启动恢复（回填子代理投影）在 SessionRuntime 构造器内完成：投影构造后
  // 立即 hydrate（Host 构造期没有订阅者，静默回填），此处不重复调用。
  subagentService.bindRuntime(runtime);
  // 完成通知注入父会话（ZCode `enqueueParentTaskNotification` → runtime command
  // queue 的 `task-notification` 命令；Vela 对应 `enqueueBackgroundResult`）。
  subagentService.onCompletion((notification) => {
    runtime.enqueueBackgroundResult(
      notification.parentSessionId,
      notification.text,
    );
  });

  const collection = new ServiceCollection()
    .register(ISkillsService, skills.service, {
      buildPromptContext: { params: schemas.skillsPrompt },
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
    .register(IProjectService, new ProjectService(projectsRepo, (projectId) =>
      sessionsRepo.list({ projectId, includeArchived: true }).some((session) => runtime.hasActiveWork(session.id)),
    {
      homeDirectory: userHomeDirectory,
      resolveExtraCommandRoots: () =>
        pluginsServiceImpl.listEnabledPluginCommandRoots(),
    }), {
      list: { result: z.array(projectSchema) },
      add: { params: schemas.projectAdd, result: projectSchema },
      onDynamicProjectChanged: { params: schemas.empty },
      update: { params: schemas.projectUpdate, result: projectSchema },
      remove: { params: schemas.projectId, result: okResult },
      open: { params: schemas.projectId, result: projectSchema },
      getLastSelection: { params: schemas.empty, result: schemas.projectSelectionResult },
      rememberLastSelection: { params: schemas.projectSelection, result: schemas.projectSelectionResult },
      readPresentation: { params: schemas.projectId, result: workspacePresentationSchema },
    })
    .register(ISessionService, new SessionService(sessionsRepo, runtime), {
      onDynamicSessionChanged: { params: schemas.sessionFilter },
      previewDeletion: { params: schemas.sessionId },
      permanentlyDelete: { params: schemas.sessionDeletion, result: okResult },
      fileChanges: { params: schemas.sessionTurn },
      previewFileRewind: { params: schemas.sessionTurn },
      rewindFiles: { params: schemas.sessionRewind },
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
      onDynamicSessionEvent: { params: schemas.sessionSubscription },
      onDynamicApprovalInbox: { params: schemas.empty },
      send: { params: schemas.agentSend, result: schemas.agentSendResult },
      cancel: { params: schemas.sessionId, result: okResult },
      compact: schemas.compact,
      ...schemas.backgroundWork,
      goal: { params: schemas.agentGoal, result: goalResultSchema },
      removeQueued: { params: schemas.agentQueueItem, result: okResult },
      editQueued: { params: schemas.agentEditQueued, result: okResult },
      reorderQueued: { params: schemas.agentReorderQueued, result: okResult },
      sendQueuedNow: { params: schemas.agentQueueItem, result: okResult },
      setAutoDrain: { params: schemas.agentAutoDrain, result: okResult },
      stopSubagent: {
        params: schemas.agentStopSubagent,
        result: z.object({ stopped: z.boolean() }).strict(),
      },
      respondPermission: { params: schemas.agentPermission, result: okResult },
      listExternalReadGrants: { params: schemas.sessionId, result: schemas.externalReadGrants },
      revokeExternalReadGrant: { params: schemas.revokeExternalRead, result: okResult },
    })
    .register(IMcpService, new McpServiceImpl(paths.mcpFile, mcp, initialMcpConnection), {
      list: {},
      // 显式探活：与 list 同样无参，返回探活后的快照。
      probe: {},
      save: {
        params: z
          .object({
            servers: z.record(z.string().min(1), mcpServerConfigSchema),
          })
          .strict(),
      },
    })
    .register(IProviderService, new ProviderService(providersRepo), {
      discoverModels: { params: providerDiscoveryInputSchema, result: providerDiscoveryResultSchema },
      onDynamicProviderChanged: { params: schemas.empty },
      list: { result: z.array(providerViewSchema) },
      getPreferredModel: { result: z.string().nullable() },
      setPreferredModel: { params: schemas.preferredModel },
      connectCloudModel: { params: cloudModelSetupInputSchema, result: cloudModelSetupResultSchema },
      upsert: { params: schemas.providerUpsert, result: providerViewSchema },
      remove: { params: schemas.providerId, result: okResult },
    })
    .register(
      IModelsCatalogService,
      catalog,
      {
        list: { params: schemas.modelsCatalogList, result: modelsCatalogStateSchema },
        refresh: {
          params: schemas.modelsCatalogRefresh,
          result: modelsCatalogStateSchema,
        },
      },
    )
    .register(IFileService, fileService, {
      onDynamicFileTreeChanged: { params: schemas.gitStatus },
      readImagePreview: { params: schemas.fileImage },
      readMediaPreview: { params: schemas.fileMedia },
      searchWorkspaceFiles: { params: schemas.fileSearch },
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
      getChanges: schemas.gitChanges,
      diff: { params: schemas.gitDiff },
    })
    .register(ITerminalService, new TerminalServiceImpl(terminal), {
      onDynamicTerminalData: { params: schemas.terminalId },
      onDynamicTerminalExit: { params: schemas.terminalId },
      create: { params: schemas.terminalCreate },
      write: { params: schemas.terminalWrite, result: okResult },
      resize: { params: schemas.terminalResize, result: okResult },
      dispose: { params: schemas.terminalId, result: okResult },
    })
    .register(
      IAppService,
      new AppServiceImpl(options.version, options.platform, paths.userDataDir),
      { info: { params: schemas.empty } },
    )
    .register(IPluginsService, pluginsServiceImpl, {
      getOverview: {
        params: schemas.pluginsOverview,
        result: pluginsOverviewResultSchema,
      },
      getReferenceCatalog: {
        params: schemas.pluginsOverview,
        result: pluginReferenceCatalogResultSchema,
      },
      addMarketplace: {
        params: schemas.pluginsAddMarketplace,
        result: pluginsMutationResultSchema,
      },
      removeMarketplace: {
        params: schemas.pluginsRemoveMarketplace,
        result: pluginsMutationResultSchema,
      },
      updateMarketplace: {
        params: schemas.pluginsUpdateMarketplace,
        result: pluginsMutationResultSchema,
      },
      installPlugin: {
        params: schemas.pluginsMutation,
        result: pluginsMutationResultSchema,
      },
      uninstallPlugin: {
        params: schemas.pluginsMutation,
        result: pluginsMutationResultSchema,
      },
      setPluginEnabled: {
        params: schemas.pluginsSetEnabled,
        result: pluginsMutationResultSchema,
      },
    });

  const initial = attachTransport(transport, terminal);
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
    modelsCatalogService: collection.get(IModelsCatalogService),
    pluginsService: collection.get(IPluginsService),
  };

  // 频道集合与 accessor 必须一一对应：漏接一个服务会在启动时就暴露。
  assertChannelsCoverAccessor(collection, services);

  let shutdown: Promise<void> | undefined;
  async function closeServices(): Promise<void> {
    // peer.dispose 会触发 onDidClose 并修改 rpcAttachments；按快照关闭每条连接。
    for (const { channelServer, peer } of [...rpcAttachments]) {
      channelServer.dispose();
      peer.dispose();
    }
    providerUpdates.dispose();
    fileService.dispose();
    try {
      const results = await Promise.allSettled([
        subagentService.close(), runtime.dispose(), mcp.close(),
        ...[...connectionTerminals].map((service) => service.disposeAll()),
      ]);
      for (const result of results) {
        if (result.status === "rejected") throw result.reason;
      }
    } finally {
      database.close();
    }
  }

  return {
    peer,
    channelServer,
    services,
    collection,
    attachTransport,
    dispose: () => shutdown ??= closeServices(),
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