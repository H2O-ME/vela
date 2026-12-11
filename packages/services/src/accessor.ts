import type { IProjectService } from "#src/project/contract.js";
import type { ISessionService } from "#src/session/contract.js";
import type { IAgentService } from "#src/agent/contract.js";
import type { IProviderService } from "#src/provider/contract.js";
import type { IFileService } from "#src/file/contract.js";
import type { IAttachmentService } from "#src/attachment/contract.js";
import type { IGitService } from "#src/git/contract.js";
import type { ITerminalService } from "#src/terminal/contract.js";
import type { IAppService } from "#src/app/contract.js";
import type { IMcpService } from "#src/mcp/service.js";
import type { ISkillsService } from "#src/skills/contract.js";
import type { ISubagentsService } from "#src/subagent/contract.js";
import type { IModelsCatalogService } from "#src/models-catalog/contract.js";
import type { IPluginsService } from "#src/plugins/contract.js";

/**
 * UI 层消费的统一服务接口。
 *
 * 逐字对齐 ZCode `packages/services/src/accessor.ts`：
 * - 属性名是 `<domain>Service`，不是裸的 `project` / `session`
 * - 可选服务用 `?`（ZCode 大量使用：手机、旧 Host、远端 capability 不同）
 *
 * 形状一致的好处：client 组装代码与服务实现共用同一个约束，
 * 新增服务时漏接会在编译期报错，而不是运行时 method not found。
 */
export interface IServiceAccessor {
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
}
