import { z } from "zod";
import { modelSelectionSchema } from "./domain/model.js";

/**
 * 子智能体（agents）契约。
 *
 * 逐条照 ZCode `packages/shared/src/subagents-types.ts` 移植，按 Vela 现有能力裁剪：
 *
 * 保留：scope / source / 诊断、`AgentSummary` 的可见字段（含插件来源的
 * `source: "plugin"` / `pluginId` / `pluginName`）、创建/更新/删除入参、
 * 稳定 id 生成（`createAgentStateId`）。
 *
 * 省略（理由随条目）：
 * - `skills` / `mcpServers`：Vela 的技能按会话注入、MCP 配置是全局的，
 *   "按 agent 收窄"没有对应运行时能力，写了也不会生效（缺能力就不伪造字段）；
 * - `builtInThoughtLevelOverrides`（独立档位覆盖字段）：Vela 的
 *   `builtInModelSelectionOverrides` 直接保存含 `options.reasoningLevel` 的
 *   `ModelSelection`，与 ZCode 新版单一 selection map 同职责（旧双 map 仅用于
 *   版本回滚迁移，Vela 从未写过，无需保留）；
 * - 远端作用域的推理档位：Vela 没有远端设备。
 *
 * 启停（`enabled`）**保留**：它是 ZCode 设置页「子智能体」分区的核心交互，
 * 且 Vela 的磁盘状态文件与技能启停同一机制，不需要额外能力。
 */

/** 作用域（ZCode `AgentScope`，不含 plugin；插件 agent 作用域沿用安装作用域）。 */
export const agentScopeSchema = z.enum(["built-in", "workspace", "user"]);
export type AgentScope = z.infer<typeof agentScopeSchema>;

/** 来源（ZCode `AgentSource`，含插件发现的只读 profile）。 */
export const agentSourceSchema = z.enum(["built-in", "user", "plugin"]);
export type AgentSource = z.infer<typeof agentSourceSchema>;

/** 内置子智能体名（ZCode `BuiltInSubagentName`）。 */
export type BuiltInSubagentName = "general-purpose" | "Explore";

export const agentColorSchema = z.enum([
  "red",
  "blue",
  "green",
  "yellow",
  "purple",
  "orange",
  "pink",
  "cyan",
]);
export type AgentColor = z.infer<typeof agentColorSchema>;

/**
 * 权限模式（ZCode `AgentPermissionMode`）。
 *
 * Vela 的会话权限只有 build / guarded / yolo 三档（AGENTS.md 第 1 条），
 * 这里的枚举只用于**解析 frontmatter**——把 ZCode 的写法映射到 Vela 三档，
 * 未知值一律忽略（不因为一个不认识的字段就让 profile 消失）。
 */
export const agentPermissionModeSchema = z.enum([
  "acceptEdits",
  "auto",
  "bypassPermissions",
  "default",
  "dontAsk",
  "plan",
]);
export type AgentPermissionMode = z.infer<typeof agentPermissionModeSchema>;

/** ZCode `agentPermissionMode → Vela 会话权限模式` 的映射（无法映射时为 undefined）。 */
export function toSessionPermissionMode(
  mode: AgentPermissionMode | undefined,
): "build" | "guarded" | "yolo" | undefined {
  switch (mode) {
    case "acceptEdits":
    case "default":
      return "guarded";
    case "bypassPermissions":
    case "dontAsk":
      return "yolo";
    case "auto":
    case "plan":
      // Vela 没有 plan 阶段，auto 也不等同任何一档；保守沿用继承父会话。
      return undefined;
    default:
      return undefined;
  }
}

export const agentDiagnosticSchema = z.object({
  code: z.string(),
  message: z.string(),
  path: z.string().optional(),
});
export type AgentDiagnostic = z.infer<typeof agentDiagnosticSchema>;

export const agentSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  systemPrompt: z.string(),
  color: agentColorSchema.optional(),
  /**
   * 生效的模型选择（ZCode `AgentSummary.modelSelection`）。
   *
   * 内置项取自 `agents-state.json` 的覆盖，用户自定义项取自 Markdown 的
   * `model` 字段；缺席 = 继承父会话模型。
   */
  modelSelection: modelSelectionSchema.optional(),
  /** `["*"]` 或显式 allowlist（ZCode `AgentProfile.tools`）。 */
  tools: z.array(z.string()).optional(),
  disallowedTools: z.array(z.string()).optional(),
  injectAgentsMd: z.boolean().optional(),
  permissionMode: agentPermissionModeSchema.optional(),
  maxTurns: z.number().int().positive().optional(),
  /** 定义文件绝对路径；内置为 `built-in:<name>`。 */
  path: z.string(),
  scope: agentScopeSchema,
  source: agentSourceSchema,
  enabled: z.boolean(),
  readOnly: z.boolean().optional(),
  /** workspace 作用域所属项目根。 */
  projectPath: z.string().optional(),
  /** 来源插件（`source === "plugin"` 时由插件发现填充）。 */
  pluginId: z.string().optional(),
  pluginName: z.string().optional(),
  diagnostics: z.array(agentDiagnosticSchema).optional(),
});
export type AgentSummary = z.infer<typeof agentSummarySchema>;

export const agentsCapabilitySchema = z.object({
  userScopeAvailable: z.boolean(),
  userScopeReason: z.literal("desktop_only").optional(),
});
export type AgentsCapability = z.infer<typeof agentsCapabilitySchema>;

export const agentsListResultSchema = z.object({
  /** 运行期可见的完整清单（内置 → 用户 → 项目 → 插件及唯一裸名别名，按名去重后段覆盖前段）。 */
  agents: z.array(agentSummarySchema),
  /** 用户作用域的可编辑条目（设置页分组用）。 */
  userAgents: z.array(agentSummarySchema),
  /** 插件贡献的只读资源投影（一文件一条规范名，不含运行时裸名别名）。 */
  pluginAgents: z.array(agentSummarySchema),
  capability: agentsCapabilitySchema,
  diagnostics: z.array(agentDiagnosticSchema),
});
export type AgentsListResult = z.infer<typeof agentsListResultSchema>;

/** 创建/更新时的配置（ZCode `SubAgentConfig` 的 Vela 子集）。 */
export const subAgentConfigSchema = z
  .object({
    name: z.string().min(1),
    description: z.string().min(1),
    systemPrompt: z.string().min(1),
    color: agentColorSchema.optional(),
    tools: z.array(z.string()).optional(),
    disallowedTools: z.array(z.string()).optional(),
    injectAgentsMd: z.boolean().optional(),
    permissionMode: agentPermissionModeSchema.optional(),
    maxTurns: z.number().int().positive().optional(),
    /** `providerId/modelId`；缺省 = 继承父会话模型。 */
    model: z.string().optional(),
    /**
     * 推理档位（照 ZCode Markdown 的独立 `thoughtLevel` 键）：
     * 与 `model` 一起在写盘时合并成 `ModelSelection.options.reasoningLevel`。
     */
    thoughtLevel: z.string().trim().min(1).optional(),
  })
  .strict();
export type SubAgentConfig = z.infer<typeof subAgentConfigSchema>;

export const agentCreateParamsSchema = z
  .object({
    config: subAgentConfigSchema,
    scope: z.enum(["user", "workspace"]).optional(),
    workspacePath: z.string().optional(),
  })
  .strict();
export type AgentCreateParams = z.infer<typeof agentCreateParamsSchema>;

export const agentUpdateParamsSchema = z
  .object({
    agentId: z.string().min(1),
    config: subAgentConfigSchema,
    /** 重命名后旧文件位置（服务端负责删除）。 */
    oldFilePath: z.string().optional(),
    scope: z.enum(["user", "workspace"]).optional(),
    workspacePath: z.string().optional(),
  })
  .strict();
export type AgentUpdateParams = z.infer<typeof agentUpdateParamsSchema>;

export const agentDeleteParamsSchema = z
  .object({ agentId: z.string().min(1), filePath: z.string().min(1), workspacePath: z.string().optional() })
  .strict();
export type AgentDeleteParams = z.infer<typeof agentDeleteParamsSchema>;

/**
 * 稳定 id（ZCode `createAgentStateId`）：`${source}:${scope}:${name 小写}`。
 *
 * id 不含路径，因此重命名以外的一切变更（改描述、改工具）都不会让启停记录
 * 失联；重命名会换 id，由服务端把旧禁用记录迁到新 id（ZCode
 * `migrateDisabledAgentId` 同职责）。
 */
export function createAgentStateId(input: {
  name: string;
  scope: AgentScope;
  source: AgentSource;
}): string {
  return `${input.source}:${input.scope}:${input.name.trim().toLowerCase()}`;
}

/** 内置子智能体名集合（禁止用户创建同名文件，ZCode `assertNotBuiltInName`）。 */
export const BUILT_IN_AGENT_NAMES: ReadonlySet<string> = new Set([
  "general-purpose",
  "Explore",
]);
