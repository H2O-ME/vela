import type { AgentTool } from "../tool.js";
import { bashTool } from "./bash.js";
import { builtinTools } from "./files.js";
import { todoReadTool, todoWriteTool } from "./todo.js";
import { webFetchTool } from "./webfetch.js";

export * from "./path.js";
export { acquireFileMutation } from "./file-write.js";
export { bashTool, createBashTool, type BackgroundBashPort, type BashExit } from "./bash.js";
export { listFilesTool, searchFilesTool } from "./search.js";
export {
  builtinTools,
  readFileTool,
  writeFileTool,
  editFileTool,
} from "./files.js";
export { todoReadTool, todoWriteTool } from "./todo.js";
export { webFetchTool, clearWebFetchCacheForTests } from "./webfetch.js";
export {
  createSkillTool,
  expandSkillContextVariables,
  type SkillToolInput,
} from "./skill.js";
// Agent / Task 子代理工具：需 SubagentPort 注入，不进 defaultTools（同 Skill）。
export { createAgentTools } from "./agent.js";
export { levenshteinDistance } from "./levenshtein.js";

/**
 * 默认工具集：文件读写 + 搜索 + 命令执行 + 会话任务清单 + 网页抓取。
 *
 * `Skill` **不在这里**：它需要 `SkillPort` 实例（Host 注入），而默认集是
 * 纯常量。需要技能的调用方用 `createSkillTool(port)` 追加，与 MCP 工具
 * 的注入方式一致（`registerMcpTools`）。
 */
export const defaultTools: AgentTool[] = [
  ...builtinTools,
  bashTool,
  todoReadTool,
  todoWriteTool,
  webFetchTool,
];
