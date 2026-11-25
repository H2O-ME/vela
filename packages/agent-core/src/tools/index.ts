import type { AgentTool } from "../tool.js";
import { bashTool } from "./bash.js";
import { builtinTools } from "./files.js";

export * from "./path.js";
export { bashTool } from "./bash.js";
export { builtinTools, readFileTool, writeFileTool, editFileTool, listFilesTool, searchFilesTool } from "./files.js";

/** 默认工具集：文件读写 + 搜索 + 命令执行。 */
export const defaultTools: AgentTool[] = [...builtinTools, bashTool];
