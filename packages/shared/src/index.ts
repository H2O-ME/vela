export * from "./ids.js";
export * from "./channels.js";
export * from "./domain/index.js";
export * from "./protocol/index.js";
// MCP 契约（配置类型、端口、工具命名）必须与频道名一样对所有层可见：
// contracts / adapters / core 三层都要用，且 shared 无运行时依赖，放这里最合适。
export * from "./mcp.js";
export * from "./process-env.js";
