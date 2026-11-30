/**
 * `@vela/services/node` —— Node 侧实现入口。
 *
 * 照 ZCode `packages/services/src/node.ts` 的划分：凡是需要 `node:*`、
 * SQLite、PTY、子进程的东西都在这里，**不进根入口**。
 *
 * 消费方：Electron 的 host 进程（utilityProcess）与测试。
 */

// 服务实现
export { ProjectService } from "#src/project/service.js";
export { SessionService } from "#src/session/service.js";
export { AgentService } from "#src/agent/agent.js";
export { ProviderService } from "#src/provider/service.js";
export { FileService } from "#src/file/service.js";
export { GitServiceImpl } from "#src/git/service.js";
export { TerminalServiceImpl } from "#src/terminal/service.js";
export { AppServiceImpl } from "#src/app/service.js";
export { createSkillsService } from "#src/skills/service.js";
export {
  walkSkillMarkdownPaths,
  scanSkillFilesUnderRoot,
} from "#src/skills/discovery.js";
export { readSkillFrontmatter } from "#src/skills/frontmatter.js";
export { resolveSkillRoots } from "#src/skills/roots.js";

// 领域服务与仓储
export { ProjectRepository } from "#src/project-repository.js";
export { SessionRepository } from "#src/session-repository.js";
export { ProviderRepository, SecretBox } from "#src/provider-repository.js";
export { SessionRuntime } from "#src/session-runtime.js";
export type { SessionRuntimeDeps } from "#src/session-runtime.js";
export { SubagentService } from "#src/subagent/service.js";
export type {
  SubagentRuntimeHost,
  SubagentServiceDeps,
} from "#src/subagent/service.js";
export {
  resolveAgentProfile,
  toRuntimeAgentProfile,
} from "#src/subagent/profiles.js";
export { createSubagentsService } from "#src/subagent/agents-service.js";
export type { SubagentsServiceDeps } from "#src/subagent/agents-service.js";
export type { AgentStorageOptions } from "#src/subagent/storage.js";
export { FileSystemService } from "#src/filesystem-service.js";
export { GitService } from "#src/git-service.js";
export { TerminalService } from "#src/terminal-service.js";

// 装配
export { createHost, hostSchemas } from "#src/host.js";
export type { HostOptions, VelaHost } from "#src/host.js";
export { loadOrCreateSecret, resolveAppPaths } from "#src/app-paths.js";
export { runProcess, buildBaseEnv } from "#src/process.js";
export { readRows, readRow, execRun } from "#src/sqlite-util.js";
