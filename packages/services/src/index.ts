/**
 * `@vela/services` 根入口 —— **browser-safe**。
 *
 * 照 ZCode `packages/services/src/index.ts` 的划分：根入口只导出
 * descriptor、契约与集合，**绝不**引入 `node:*` / SQLite / PTY。
 * 理由：renderer 会 import 这个入口拿频道名与类型，
 * 一旦这里牵进 `@lydell/node-pty`，renderer 打包就会解析 `node:*` 而失败。
 *
 * Node 侧的实现（仓储、运行时、Host 装配）从 `@vela/services/node` 引入。
 */

// Descriptors & collection
export {
  type ServiceDescriptor,
  createServiceDescriptor,
} from "#src/descriptors.js";
export {
  ServiceCollection,
  type MethodValidators,
  type SchemaLike,
} from "#src/collection.js";

// Accessor
export type { IServiceAccessor } from "#src/accessor.js";

// 服务契约（interface 与同名 const 合并导出）
export { IProjectService } from "#src/project/contract.js";
export { ISessionService } from "#src/session/contract.js";
export { IAgentService } from "#src/agent/contract.js";
export { IProviderService } from "#src/provider/contract.js";
export { IFileService } from "#src/file/contract.js";
export { IAttachmentService } from "#src/attachment/contract.js";
export { IGitService } from "#src/git/contract.js";
export { ITerminalService } from "#src/terminal/contract.js";
export { IAppService } from "#src/app/contract.js";
export { IMcpService } from "#src/mcp/service.js";
export { ISkillsService } from "#src/skills/contract.js";
export { IWorkflowService } from "#src/workflow/contract.js";
// workflow 的实现（runtime 宿主 / 文件 JSONL 存储）依赖 node:path 与 agent-core，
// 只从 `@vela/services/node` 导出。根入口一旦转发它们，renderer 会经
// client 的 serviceAccess import 到本文件，Vite 把 node:path externalize 后
// 启动即抛错整页白屏（实机：Electron 窗口停在 #e5e5e5 底色）。
