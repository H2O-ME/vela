import { ProxyChannel, type ChannelClient, type IDisposable } from "@vela/rpc";
import {
  IAgentService,
  IAppService,
  IAttachmentService,
  IFileService,
  IGitService,
  IMcpService,
  IModelsCatalogService,
  IProjectService,
  IProviderService,
  ISessionService,
  ISkillsService,
  IPluginsService,
  ISubagentsService,
  ITerminalService,
  type IServiceAccessor,
} from "@vela/services";

/**
 * 客户端服务组装。
 *
 * 逐字对齐 ZCode `packages/client/src/remoteServiceAccess.ts` 的构造方式：
 * 每个服务一行 `ProxyChannel.toService<T>(channelClient.getChannel(X.channelName))`。
 *
 * 为什么不用手写 RPC 方法名字符串：频道名与方法是跨进程契约，
 * 手写时改名只能靠人肉同步；而 descriptor 让改名在编译期就传播到两侧。
 */
export class ServiceAccess implements IServiceAccessor, IDisposable {
  readonly projectService: IProjectService;
  readonly sessionService: ISessionService;
  readonly agentService: IAgentService;
  readonly providerService: IProviderService;
  readonly fileService: IFileService;
  readonly attachmentService: IAttachmentService;
  readonly gitService: IGitService;
  readonly terminalService: ITerminalService;
  readonly appService: IAppService;
  readonly mcpService: IMcpService;
  readonly skillsService: ISkillsService;
  readonly subagentsService: ISubagentsService;
  readonly modelsCatalogService: IModelsCatalogService;
  readonly pluginsService: IPluginsService;

  constructor(channelClient: ChannelClient) {
    this.projectService = ProxyChannel.toService<IProjectService>(
      channelClient.getChannel(IProjectService.channelName),
    );
    this.sessionService = ProxyChannel.toService<ISessionService>(
      channelClient.getChannel(ISessionService.channelName),
    );
    this.agentService = ProxyChannel.toService<IAgentService>(
      channelClient.getChannel(IAgentService.channelName),
    );
    this.providerService = ProxyChannel.toService<IProviderService>(
      channelClient.getChannel(IProviderService.channelName),
    );
    this.fileService = ProxyChannel.toService<IFileService>(
      channelClient.getChannel(IFileService.channelName),
    );
    this.attachmentService = ProxyChannel.toService<IAttachmentService>(
      channelClient.getChannel(IAttachmentService.channelName),
    );
    this.gitService = ProxyChannel.toService<IGitService>(
      channelClient.getChannel(IGitService.channelName),
    );
    this.terminalService = ProxyChannel.toService<ITerminalService>(
      channelClient.getChannel(ITerminalService.channelName),
    );
    this.appService = ProxyChannel.toService<IAppService>(
      channelClient.getChannel(IAppService.channelName),
    );
    this.mcpService = ProxyChannel.toService<IMcpService>(
      channelClient.getChannel(IMcpService.channelName),
    );
    this.skillsService = ProxyChannel.toService<ISkillsService>(
      channelClient.getChannel(ISkillsService.channelName),
    );
    this.subagentsService = ProxyChannel.toService<ISubagentsService>(
      channelClient.getChannel(ISubagentsService.channelName),
    );
    this.modelsCatalogService = ProxyChannel.toService<IModelsCatalogService>(
      channelClient.getChannel(IModelsCatalogService.channelName),
    );
    this.pluginsService = ProxyChannel.toService<IPluginsService>(
      channelClient.getChannel(IPluginsService.channelName),
    );
  }

  dispose(): void {
    // 服务代理本身无状态（每次属性访问走 channel），
    // 释放责任在 ChannelClient —— 它会摘掉所有事件订阅。
  }
}
