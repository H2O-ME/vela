export * from "./ids.js";
export * from "./channels.js";
export * from "./domain/index.js";
export * from "./protocol/index.js";
// MCP 契约（配置类型、端口、工具命名）必须与频道名一样对所有层可见：
// contracts / adapters / core 三层都要用，且 shared 无运行时依赖，放这里最合适。
export * from "./mcp.js";
// 技能契约与扫描策略必须与频道名一样对所有层可见：桌面端服务与 agent 端
// 适配器要用同一份"该进入哪些目录"的规则（ZCode 同一布局）。
export * from "./skills-types.js";
export * from "./skills-listing.js";
export * from "./skills-port.js";
// 子代理（Agent 工具）契约：agent-core 声明端口，services 注入实现。
export * from "./subagent-port.js";
export * from "./agent-tool-contract.js";
export * from "./background-bash-output.js";
// Agent 类型清单公告（ZCode subagent/listing.ts）：纯函数，services 每轮调用。
export * from "./agent-listing.js";
// 子智能体（agents）契约与 Markdown 解析：设置页、服务与运行时共用同一份发现规则。
export * from "./agent-types.js";
export * from "./agent-markdown.js";
export * from "./process-env.js";
// 模型能力目录（models.dev 快照）：推理档位/上下文窗口的可选补全数据源。
export * from "./models-catalog.js";
// 权限规则主体归一化：WebFetch「本会话始终允许」记域名主体而非原始 URL
// （ZCode domainRuleSubject），Host 生成选项与 agent-core 裁决共用。
export * from "./permission-rules.js";
// 用户配置的 endpoint（Provider baseUrl / MCP url）形态校验：仅 http(s)、
// 不允许把凭据写进 URL。刻意不拒绝环回与私网（Ollama / 本地 MCP 是一等场景），
// 与 WebFetch 的 SSRF 策略不同——理由见文件头。
export * from "./endpoint-url.js";
export * from "./text-diff.js";
export * from "./git.js";
// 插件市场契约（总览形状 + 能力位）：Host 服务与设置页共用同一份定义。
export * from "./plugin-types.js";
