import { openDatabase } from "@vela/db";
import { createProvider, providerPresets } from "@vela/provider";
import { ChannelServer, RpcPeer, type Transport } from "@vela/rpc";
import {
  conversationRowSchema,
  permissionDecisionSchema,
  projectSchema,
  providerViewSchema,
  sessionSchema,
  ServiceChannels,
} from "@vela/shared";
import { z } from "zod";
import { IAgentService } from "#src/agent/contract.js";
import { AgentService } from "#src/agent/agent.js";
import { IAppService } from "#src/app/contract.js";
import { AppServiceImpl } from "#src/app/service.js";
import { IFileService } from "#src/file/contract.js";
import { FileService } from "#src/file/service.js";
import { IGitService } from "#src/git/contract.js";
import { GitServiceImpl } from "#src/git/service.js";
import { IProjectService } from "#src/project/contract.js";
import { ProjectService } from "#src/project/service.js";
import { IProviderService } from "#src/provider/contract.js";
import { ProviderService } from "#src/provider/service.js";
import { ISessionService } from "#src/session/contract.js";
import { SessionService } from "#src/session/service.js";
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
}

export interface VelaHost {
  peer: RpcPeer;
  channelServer: ChannelServer;
  services: IServiceAccessor;
  collection: ServiceCollection;
  dispose(): void;
}

// ---------------------------------------------------------------------------
// 参数校验 schema
//
// 照 ZCode 的分工：interface 负责编译期，Zod 负责运行期。
// renderer 是不可信边界——只靠类型无法阻止被注入的脚本发送形状错误的请求。
// ---------------------------------------------------------------------------

const id = z.string().min(1);
const modelSelection = z.object({ providerId: id, modelId: id }).strict();
const okResult = z.object({ ok: z.literal(true) }).strict();

const schemas = {
  projectAdd: z.object({ rootPath: id, name: z.string().min(1).optional() }).strict(),
  projectUpdate: z
    .object({ projectId: id, name: z.string().min(1).optional(), pinned: z.boolean().optional() })
    .strict(),
  projectId: z.object({ projectId: id }).strict(),

  sessionList: z
    .object({ projectId: id.optional(), includeArchived: z.boolean().optional() })
    .strict(),
  sessionCreate: z
    .object({
      projectId: id,
      title: z.string().optional(),
      model: modelSelection.nullable().optional(),
    })
    .strict(),
  sessionPatch: z
    .object({
      sessionId: id,
      title: z.string().min(1).optional(),
      archived: z.boolean().optional(),
      model: modelSelection.nullable().optional(),
    })
    .strict(),
  sessionId: z.object({ sessionId: id }).strict(),

  agentSend: z.object({ sessionId: id, text: z.string().min(1) }).strict(),
  agentPermission: z
    .object({ sessionId: id, requestId: id, decision: permissionDecisionSchema })
    .strict(),

  providerUpsert: z
    .object({
      id: id.optional(),
      name: z.string().min(1),
      kind: z.string().min(1),
      baseUrl: z.string().nullable().optional(),
      apiKey: z.string().optional(),
      models: z
        .array(
          z
            .object({
              id,
              name: z.string().min(1),
              contextWindow: z.number().int().positive().nullable(),
              supportsTools: z.boolean(),
            })
            .strict(),
        )
        .optional(),
      enabled: z.boolean().optional(),
    })
    .strict(),
  providerId: z.object({ providerId: id }).strict(),

  fileList: z
    .object({ rootPath: id, relativePath: z.string(), depth: z.number().int().min(1).max(3) })
    .strict(),
  fileRead: z.object({ rootPath: id, relativePath: z.string() }).strict(),

  gitStatus: z.object({ rootPath: id }).strict(),
  gitDiff: z.object({ rootPath: id, path: z.string().optional() }).strict(),

  terminalCreate: z
    .object({ rootPath: id, cols: z.number().int().positive(), rows: z.number().int().positive() })
    .strict(),
  terminalWrite: z.object({ terminalId: id, data: z.string() }).strict(),
  terminalResize: z
    .object({ terminalId: id, cols: z.number().int().positive(), rows: z.number().int().positive() })
    .strict(),
  terminalId: z.object({ terminalId: id }).strict(),
} as const;

export const hostSchemas = { okResult } as const;

// ---------------------------------------------------------------------------

export async function createHost(transport: Transport, options: HostOptions): Promise<VelaHost> {
  const paths = resolveAppPaths(options.userDataDir);
  const secret = loadOrCreateSecret(paths);
  const database = await openDatabase(paths.databaseFile);

  const projectsRepo = new ProjectRepository(database.db, database.sqlite);
  const sessionsRepo = new SessionRepository(database.db, database.sqlite);
  const providersRepo = new ProviderRepository(database.sqlite, new SecretBox(secret));
  providersRepo.seedDefaults(providerPresets);

  const peer = new RpcPeer(transport, {
    onError: (error, context) => {
      // Host 侧错误只出现在主进程日志里；不把堆栈经 RPC 回传 renderer，
      // 避免泄漏本地路径等内部信息。
      console.error("[vela-host] rpc error", context.method ?? "(unknown)", error);
    },
  });

  const filesystem = new FileSystemService();
  const git = new GitService();
  const terminal = new TerminalService();

  const runtime = new SessionRuntime({
    sessions: sessionsRepo,
    projects: projectsRepo,
    createProvider: (input) => createProvider(input),
    resolveProviderConfig: (providerId) => providersRepo.resolveConfig(providerId),
  });

  const collection = new ServiceCollection()
    .register(IProjectService, new ProjectService(projectsRepo), {
      list: { result: z.array(projectSchema) },
      add: { params: schemas.projectAdd, result: projectSchema },
      update: { params: schemas.projectUpdate, result: projectSchema },
      remove: { params: schemas.projectId, result: okResult },
      open: { params: schemas.projectId, result: projectSchema },
    })
    .register(ISessionService, new SessionService(sessionsRepo), {
      list: { params: schemas.sessionList, result: z.array(sessionSchema) },
      create: { params: schemas.sessionCreate, result: sessionSchema },
      patch: { params: schemas.sessionPatch, result: sessionSchema },
      remove: { params: schemas.sessionId, result: okResult },
      rows: { params: schemas.sessionId, result: z.array(conversationRowSchema) },
    })
    .register(IAgentService, new AgentService(runtime, sessionsRepo), {
      send: { params: schemas.agentSend, result: okResult },
      cancel: { params: schemas.sessionId, result: okResult },
      respondPermission: { params: schemas.agentPermission, result: okResult },
    })
    .register(IProviderService, new ProviderService(providersRepo), {
      list: { result: z.array(providerViewSchema) },
      upsert: { params: schemas.providerUpsert, result: providerViewSchema },
      remove: { params: schemas.providerId, result: okResult },
    })
    .register(IFileService, new FileService(filesystem), {
      listDirectory: { params: schemas.fileList },
      readText: { params: schemas.fileRead },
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
    .register(IAppService, new AppServiceImpl(options.version, options.platform));

  const channelServer = new ChannelServer(peer, "local");
  collection.exposeOnChannelServer(channelServer);

  // 权限提示：runtime 不认识 RPC，由 Host 订阅它的 Event 后反向请求渲染进程。
  // 这是"运行时与协议解耦"的唯一接线点。
  const permissionSubscription = runtime.events.onDidRequestPermission((prompt) => {
    void peer
      .call("permission.request", {
        requestId: prompt.request.requestId,
        sessionId: prompt.request.sessionId,
        toolCallId: prompt.request.toolCallId,
        toolName: prompt.request.toolName,
        reason: prompt.request.reason,
        input: prompt.request.input,
        createdAt: Date.now(),
      })
      .catch(() => {
        // 渲染进程可能已关闭：此时没有裁决者，权限请求必须默认拒绝。
        // 与 runtime 的 abort 语义一致（见 SessionRuntime.requestPermission）。
        prompt.resolve("deny");
      });
  });

  const services: IServiceAccessor = {
    projectService: collection.get(IProjectService),
    sessionService: collection.get(ISessionService),
    agentService: collection.get(IAgentService),
    providerService: collection.get(IProviderService),
    fileService: collection.get(IFileService),
    gitService: collection.get(IGitService),
    terminalService: collection.get(ITerminalService),
    appService: collection.get(IAppService),
  };

  // 频道集合与 accessor 必须一一对应：漏接一个服务会在启动时就暴露，
  // 而不是等某次调用才发现 method not found。
  assertChannelsCoverAccessor(collection, services);

  return {
    peer,
    channelServer,
    services,
    collection,
    dispose: () => {
      permissionSubscription.dispose();
      runtime.dispose();
      terminal.disposeAll();
      channelServer.dispose();
      peer.dispose();
      database.close();
    },
  };
}

function assertChannelsCoverAccessor(
  collection: ServiceCollection,
  services: IServiceAccessor,
): void {
  const channels = new Set(collection.channelNames());
  const expected = new Set(Object.keys(ServiceChannels).map((key) => {
    const channel = ServiceChannels[key as keyof typeof ServiceChannels];
    return channel;
  }));

  for (const channel of channels) {
    if (!expected.has(channel as never)) {
      throw new Error("Service registered on undeclared channel: " + channel);
    }
  }

  const accessorCount = Object.keys(services).length;
  if (channels.size !== accessorCount) {
    throw new Error(
      "Channel/accessor mismatch: " + String(channels.size) + " channels vs " +
        String(accessorCount) + " accessor entries",
    );
  }
}
