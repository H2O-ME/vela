import type { AgentTool } from "../tool.js";
import { bashTool } from "./bash.js";
import { builtinTools } from "./files.js";
import { todoReadTool, todoWriteTool } from "./todo.js";
import { webFetchTool } from "./webfetch.js";

export * from "./path.js";
export { bashTool } from "./bash.js";
export { listFilesTool, searchFilesTool } from "./search.js";
export {
  builtinTools,
  readFileTool,
  writeFileTool,
  editFileTool,
} from "./files.js";
export { todoReadTool, todoWriteTool } from "./todo.js";
export { webFetchTool, clearWebFetchCacheForTests } from "./webfetch.js";

/** 默认工具集：文件读写 + 搜索 + 命令执行 + 会话任务清单 + 网页抓取。 */
export const defaultTools: AgentTool[] = [
  ...builtinTools,
  bashTool,
  todoReadTool,
  todoWriteTool,
  webFetchTool,
];
