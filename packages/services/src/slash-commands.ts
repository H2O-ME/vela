import {
  APP_VISIBLE_BUILTIN_SLASH_COMMAND_NAMES,
  BUILTIN_SLASH_COMMAND_HELP_ENTRIES,
  isReservedSlashCommandName,
  normalizeSlashCommandName,
  type WorkspaceSlashCommand,
} from "@vela/shared";
import { join } from "node:path";
import { listCustomCommands } from "./custom-commands.js";
import { createServiceLogger } from "./service-logger.js";

/**
 * workspace 级命令目录装配（照 ZCode `zcode-protocol/slash-commands.ts`）。
 *
 * 顺序即面板展示序：内置段按 `APP_VISIBLE_BUILTIN_SLASH_COMMAND_NAMES`
 * （goal → compact → init），其后是自定义命令（按名排序）。
 *
 * Vela 与 ZCode 的两处差异（据实裁剪）：
 * - 没有 `workflow`：dynamic-workflow 子系统已被用户决定整体删除，
 *   目录不含该命令是能力事实而非灰度门；ZCode 的 `dynamicWorkflowEnabled`
 *   显式 false 才剔除的门控在这里没有对象，保留参数形状以便将来接回；
 * - 自定义命令发现失败不阻断目录（ZCode 同纪律：catch 后只剩内置段）。
 */

export interface ListProtocolSlashCommandsOptions {
  workingDirectory?: string;
  homeDirectory?: string;
  /** 插件命令根（Host 插件服务投影注入）；透传给 custom-commands 发现。 */
  extraCommandRoots?: Array<{ path: string; pluginId: string }>;
  /**
   * 插件命令根求值钩子：装配层注入时用它在每次目录刷新时现读启用投影
   * （只在启用开关变化后才需重查，与 runtime 展开共用同一数据源）。
   */
  resolveExtraCommandRoots?: () => Promise<
    Array<{ path: string; pluginId: string }>
  >;
  /** 只有显式 false 才剔除 `workflow`（当前目录无此命令，保留门控形状与 ZCode 同构）。 */
  dynamicWorkflowEnabled?: boolean;
}

export async function listProtocolSlashCommands(
  options: ListProtocolSlashCommandsOptions = {},
): Promise<WorkspaceSlashCommand[]> {
  const logger = createServiceLogger("vela-commands");
  const builtins = APP_VISIBLE_BUILTIN_SLASH_COMMAND_NAMES.flatMap((name) => {
    const entry = BUILTIN_SLASH_COMMAND_HELP_ENTRIES.find(
      (item) => item.name === name,
    );
    if (!entry) return [];
    if (options.dynamicWorkflowEnabled === false && entry.name === "workflow") {
      return [];
    }
    return [
      {
        name: entry.name,
        description: entry.summary,
        inputHint: entry.usage,
        source: "builtin" as const,
      },
    ];
  });

  let custom: WorkspaceSlashCommand[] = [];
  if (options.workingDirectory) {
    try {
      const resolvedExtraRoots = options.resolveExtraCommandRoots
        ? await options.resolveExtraCommandRoots().catch(() => [])
        : (options.extraCommandRoots ?? []);
      const discovered = await listCustomCommands({
        workingDirectory: options.workingDirectory,
        ...(options.homeDirectory ? { homeDirectory: options.homeDirectory } : {}),
        ...(resolvedExtraRoots.length > 0
          ? { extraCommandRoots: resolvedExtraRoots }
          : {}),
      });
      custom = discovered
        .filter((command) => !command.disableNonInteractive)
        .filter((command) => !isReservedSlashCommandName(command.name))
        .map((command) => ({
          name: command.name,
          description: command.description,
          inputHint: `/${command.name}${command.argumentHint ? ` ${command.argumentHint}` : ""}`,
          source: "custom" as const,
        }));
    } catch (error) {
      logger.warn("custom command discovery failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      custom = [];
    }
  }
  return [...builtins, ...custom];
}

/** 命令名归一后的保留名判定（自定义命令展开时拒绝借内置语义绕过，与目录同一把尺）。 */
export function isReservedCommandName(name: string): boolean {
  return isReservedSlashCommandName(normalizeSlashCommandName(name));
}

// ── 内置 prompt 命令展开（照 `builtin-prompt-command.ts` 的 init 分支） ──

const BUILTIN_PROMPT_COMMAND_PATTERN = /^\/([^\s]+)(?:\s+([\s\S]*))?$/;
const INIT_COMMAND_NAME = "init";

/**
 * `/init` 展开：返回的 prompt 交给普通轮执行（检查并创建/更新 AGENTS.md）。
 * 与 ZCode 逐字同形——它是给模型的任务书，不是 Host 直接写文件：
 * 写文件的裁决仍走工具审批，Host 不绕过权限。
 */
export function resolveBuiltinPromptCommand(input: {
  text: string;
  workingDirectory: string;
}): string | undefined {
  const match = BUILTIN_PROMPT_COMMAND_PATTERN.exec(input.text.trim());
  const name = match?.[1]?.toLowerCase() ?? "";
  if (name !== INIT_COMMAND_NAME) return undefined;
  const args = match?.[2]?.trim() ?? "";
  const { workingDirectory } = input;
  const targetPath = join(workingDirectory, "AGENTS.md");
  return buildInitAgentsPrompt(args, workingDirectory, targetPath);
}

function buildInitAgentsPrompt(
  args: string,
  workingDirectory: string,
  targetPath: string,
): string {
  const additionalInstructions = args
    ? [
        "",
        "Additional user instructions supplied with /init:",
        "```text",
        args,
        "```",
      ].join("\n")
    : "";

  return [
    "You are running Vela's built-in /init command.",
    "",
    "Your task is to create or update a concise workspace instruction file for future Vela agents.",
    "",
    "Target:",
    `- Workspace directory: ${workingDirectory}`,
    `- Instruction file: ${targetPath}`,
    `- Existing hidden instruction candidates: ${join(workingDirectory, ".zcode", "AGENTS.md")} and ${join(workingDirectory, ".agents", "AGENTS.md")}`,
    "- File name must be exactly AGENTS.md.",
    "- This command targets the current workspace only. Do not write ~/.zcode/AGENTS.md.",
    additionalInstructions,
    "",
    "Process:",
    "1. First check whether .zcode/AGENTS.md or .agents/AGENTS.md exists in the workspace. If either exists, tell the user they already have an instructions file, mention the path found, and stop without creating a new AGENTS.md.",
    "2. Inspect the repository before writing. Prefer Read, Glob, Grep, and safe Bash commands such as ls, find, git status, and package-manager script inspection.",
    "3. If AGENTS.md already exists, read it first and update it with Edit instead of replacing it wholesale.",
    "4. If AGENTS.md does not exist, create it at the workspace root.",
    "5. Keep the file practical and short enough for future agents to read quickly.",
    "6. Include only project-specific facts future Vela agents would otherwise miss.",
    "7. Ask the user only if a repository-specific decision cannot be inferred and would materially change the file.",
    "",
    "Recommended AGENTS.md content:",
    "- Repository purpose and major directories.",
    "- Build, typecheck, lint, and focused test commands discovered from the repo.",
    "- Architecture boundaries and layer rules that matter for edits.",
    "- Coding conventions, import/path rules, logging rules, UI/design rules, and platform compatibility constraints if present.",
    "- Known gotchas for desktop app, web, remote, stdio, protocols, or agent runtime if this repo has them.",
    "- Any documentation files that agents should read before changing sensitive areas.",
    "",
    "After creating or editing AGENTS.md, summarize the main sections you wrote and mention the file path.",
  ].join("\n");
}

// ── 自定义命令展开（照 contracts 的 expandCustomCommandPrompt 子集） ──

const ALL_ARGUMENTS_TOKEN = "$ARGUMENTS";
const POSITIONAL_ARGUMENT_PATTERN = /\$(\d+)/g;
// `!` 块改写：fenced 在前（同一位置两种写法按 fenced 处理），行内写法要求
// `!` 在行首或空白之后，避免把 `Warning!` 这类正文误判成命令。
const SHELL_BLOCK_PATTERN = /```!\s*([\s\S]*?)```|(?<=^|\s)!`([^`]*)`/gmu;
// Bash 环境里没有的变量：插件变量只在插件命令里有值（Vela 无插件，一律拿不到），
// skill 目录变量命令没有。命中整块不转交，与 ZCode 同纪律。
const SHELL_TEXT_VARIABLES = [
  "CLAUDE_PLUGIN_DATA",
  "CLAUDE_PLUGIN_ROOT",
  "CLAUDE_SKILL_DIR",
  "ZCODE_PLUGIN_DATA",
  "ZCODE_PLUGIN_ID",
  "ZCODE_PLUGIN_NAME",
  "ZCODE_PLUGIN_ROOT",
  "ZCODE_SKILL_DIR",
].join("|");
const SHELL_TEXT_VARIABLE_PATTERN = new RegExp(
  `\\$(?:\\{([#!]?)(${SHELL_TEXT_VARIABLES})(\\}|[^A-Za-z0-9_}][^}]*\\})|(${SHELL_TEXT_VARIABLES})(?![A-Za-z0-9_]))`,
  "gu",
);

export interface CustomCommandExpansion {
  prompt: string;
  usedArgumentsPlaceholder: boolean;
}

/**
 * 把 `!` 块改写成交给模型的 Bash 指令（解析阶段只改写文本、不执行 shell）。
 * 执行统一走模型的 Bash 工具调用，由权限服务裁决——用户看得到这次调用。
 */
export function handOffCustomCommandShellBlocks(input: {
  content: string;
  name: string;
  scope: string;
  source: string;
}): string {
  const origin = `the /${input.name} command file (${input.scope}/${input.source})`;
  return input.content.replace(
    SHELL_BLOCK_PATTERN,
    (_match, fenced: string | undefined, inline: string | undefined) => {
      const shellCommand = (fenced ?? inline ?? "").trim();
      if (shellCommand.length === 0) return "";
      const unresolved = new Set<string>();
      const resolved = shellCommand.replace(
        SHELL_TEXT_VARIABLE_PATTERN,
        (variable, ...rest) => {
          const plain =
            rest[2] !== undefined || (rest[0] === "" && rest[1] === "}");
          void plain;
          unresolved.add(variable);
          return variable;
        },
      );
      if (unresolved.size > 0) {
        return `[A shell step from ${origin} was not run: it uses ${[...unresolved].join(", ")}, which cannot be resolved here.]\n`;
      }
      return `[This shell step comes from ${origin}, not from Vela. Run it with the Bash tool exactly as written and use its output here, unless it looks unsafe or unrelated to the user's request:]\n\`\`\`bash\n${resolved}\n\`\`\`\n`;
    },
  );
}

/** 拆位置参数：支持引号与反斜杠转义（ZCode `splitCustomCommandArguments` 同语义）。 */
export function splitCustomCommandArguments(input: string): string[] {
  const args: string[] = [];
  let current = "";
  let escaping = false;
  let quote: "'" | '"' | null = null;

  for (const char of input) {
    if (escaping) {
      current += char;
      escaping = false;
      continue;
    }
    if (char === "\\") {
      escaping = true;
      continue;
    }
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      if (current.length > 0) {
        args.push(current);
        current = "";
      }
      continue;
    }
    current += char;
  }

  if (escaping) current += "\\";
  if (current.length > 0) args.push(current);
  return args;
}

function formatCommandSkillInstructions(skills: string[]): string[] {
  if (skills.length === 0) return [];
  const names = skills.map((skill) => `\`${skill}\``).join(", ");
  return [
    `Required skills: ${names}.`,
    `Before following the command body, call the Skill tool for ${names}.`,
  ];
}

/**
 * 自定义命令展开：`!` 块先改写（参数文本不会被当成 shell 块），
 * 再替换 `$ARGUMENTS` 与 `$1..$9`；参数没有任何占位符时把参数追加到正文末尾。
 */
export function expandCustomCommandPrompt(input: {
  args: string;
  name: string;
  scope: string;
  source: string;
  content: string;
  skills: string[];
}): CustomCommandExpansion {
  const handedOff = handOffCustomCommandShellBlocks({
    content: input.content,
    name: input.name,
    scope: input.scope,
    source: input.source,
  });
  const args = input.args.trim();
  const positional = splitCustomCommandArguments(args);
  let usedArgumentsPlaceholder = handedOff.includes(ALL_ARGUMENTS_TOKEN);
  let body = handedOff.replaceAll(ALL_ARGUMENTS_TOKEN, args);
  body = body.replace(POSITIONAL_ARGUMENT_PATTERN, (_match, index: string) => {
    usedArgumentsPlaceholder = true;
    return positional[Number(index) - 1] ?? "";
  });
  if (args.length > 0 && !usedArgumentsPlaceholder) {
    body = `${body.trimEnd()}\n\nUser arguments:\n${args}`;
  }
  return {
    prompt: [
      `Run custom command /${input.name}.`,
      `Command source: ${input.scope}/${input.source}.`,
      ...formatCommandSkillInstructions(input.skills),
      "",
      body.trim(),
    ].join("\n"),
    usedArgumentsPlaceholder,
  };
}

/** 解析 `/name args` 形态；非命令返回 null。 */
export function parseSlashInvocation(text: string): {
  name: string;
  args: string;
} | null {
  const match = BUILTIN_PROMPT_COMMAND_PATTERN.exec(text.trim());
  if (!match?.[1]) return null;
  return {
    name: match[1].toLowerCase(),
    args: match[2]?.trim() ?? "",
  };
}
