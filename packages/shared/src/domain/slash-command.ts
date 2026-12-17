import { z } from "zod";

/**
 * Slash 命令目录（照 ZCode `zcode-protocol-v4/workspace-config.ts` 的
 * `workspaceSlashCommandSchema` 与 `zcode-protocol/index.ts` 的
 * `zcodeSlashCommandSchema`）：
 *
 * - 目录由 Host 生成 workspace 级下发（内置协议命令 + 自定义命令发现），
 *   UI 不写死命令表——前端只分组展示（commands/skills/subagents）；
 * - `source` 缺省按 builtin 兼容（旧协议可能为空，ZCode 同纪律）；
 * - `inputHint` 是带参数形态的展示串（如 `/goal [pause|resume|...]`），
 *   面板右侧仍显示 `description`，hint 只作行内信息。
 *
 * Vela 的目录只含真实能力：`goal` / `compact` / `init` 三个内置命令。
 * `workflow` 依赖 dynamic-workflow 子系统（用户 2026-11-30 已决定整体删除，
 * 见记忆 `vela-workflow-feature-removed`），不进目录——没有能力就不伪造入口。
 */
export const workspaceSlashCommandSchema = z
  .object({
    name: z.string().min(1),
    description: z.string(),
    inputHint: z.string().optional(),
    source: z.enum(["builtin", "custom"]).optional(),
  })
  .strict();

export type WorkspaceSlashCommand = z.infer<typeof workspaceSlashCommandSchema>;

/** 普通输入在队列接纳后返回。没有对话行的控制命令单独带回结果。 */
export const agentSendResultSchema = z.object({
  ok: z.literal(true),
  response: z.string().optional(),
  compacted: z.boolean().optional(),
}).strict();
export type AgentSendResult = z.infer<typeof agentSendResultSchema>;

/** workspace 展示面（ZCode `zcodeWorkspacePresentationSchema` 的 Vela 子集）：`mode` 恒 `build`（Vela 无 plan 模式）。 */
export const workspacePresentationSchema = z
  .object({
    workspacePath: z.string().min(1),
    mode: z.literal("build"),
    slashCommands: z.array(workspaceSlashCommandSchema),
  })
  .strict();

export type WorkspacePresentation = z.infer<typeof workspacePresentationSchema>;

/** 内置命令帮助条目（ZCode `BUILTIN_ZCODE_SLASH_COMMAND_HELP_ENTRIES` 的 Vela 子集，逐条照其 summary/usage）。 */
export interface BuiltinSlashCommandHelpEntry {
  name: string;
  summary: string;
  usage: string;
}

/**
 * App `/` 面板可见内置顺序（照 ZCode `APP_PROTOCOL_VISIBLE_BUILTIN_SLASH_COMMAND_NAMES`
 * 去掉 `workflow`）：`goal` 在前 `compact` 次之 `init` 末位。
 */
export const APP_VISIBLE_BUILTIN_SLASH_COMMAND_NAMES = [
  "goal",
  "compact",
  "init",
] as const;

export const BUILTIN_SLASH_COMMAND_HELP_ENTRIES: readonly BuiltinSlashCommandHelpEntry[] = [
  {
    name: "goal",
    summary: "Show or set the current session goal.",
    usage: "/goal [pause|resume|clear|replace <objective>|<objective>]",
  },
  {
    name: "compact",
    summary: "Compact the current conversation with optional instructions.",
    usage: "/compact [instructions]",
  },
  {
    name: "init",
    summary: "Create or update workspace AGENTS.md instructions.",
    usage: "/init [notes]",
  },
];

/**
 * 在 HELP 条目的 usage 里取参数提示（`/...` 之后的部分）。
 * 目录装配用它拼 `inputHint`；Host 的 `listProtocolSlashCommands` 同步逻辑在 services。
 */
export function builtinSlashInputHint(usage: string): string {
  return usage;
}

/** 保留名集合（ZCode `isReservedZCodeSlashCommandName`）：内置名 + 别名 + `plan`/`compress` 一律拒绝自定义命令接管。 */
const RESERVED_SLASH_COMMAND_NAMES = new Set<string>([
  ...BUILTIN_SLASH_COMMAND_HELP_ENTRIES.flatMap((entry) => [entry.name]),
  "compress",
  "plan",
  "target",
]);

export function normalizeSlashCommandName(name: string): string {
  return name.trim().replace(/^\/+/, "").toLowerCase();
}

export function isReservedSlashCommandName(name: string): boolean {
  return RESERVED_SLASH_COMMAND_NAMES.has(normalizeSlashCommandName(name));
}
