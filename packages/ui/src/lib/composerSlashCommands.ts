import type { PromptInputSuggestionItem } from "./promptInputTriggers.js";

/**
 * App 层斜杠命令（照 ZCode `slashCommandHelpers.ts` 的 `AppSlashCommand` 移植）。
 *
 * 与「插入文本的 mention」不同：选中即执行 UI 行为（不插入、不发送）。
 * ZCode 的 CLI catalog / skills / subagents 面板在 Vela 没有对应服务，
 * 因此 `/` 面板当前只有这类本地命令；命令本身都是 Vela 真实存在的动作。
 */
export interface AppSlashCommand {
  /** 命令值（不含 `/`）。 */
  value: string;
  /** 本地化操作名称；省略时保留斜杠命令形式。 */
  label?: string;
  /** 本地化描述，直接展示在 `/` 面板。 */
  description: string;
  /** 额外搜索关键词；同时包含中英文别名。 */
  keywords?: readonly string[];
  /**
   * 命令带参数（ZCode `/expert [status|resume|stop|<task>]` 同形）。
   *
   * 面板只能选中命令 token 本身，参数是在 token 之后继续输入的；因此这类命令
   * 除了面板执行，还要在提交路径上解析整段草稿（`parseAppSlashCommandInput`），
   * 否则 `/expert 任务` 会被当成普通消息发进对话。
   */
  takesArguments?: boolean;
  /** `args` 是去掉命令 token 之后剩下的草稿（无参数时为空字符串）。 */
  run: (args: string) => void | Promise<boolean>;
}

const APP_SLASH_SUGGESTION_ID_PREFIX = "app-slash:";

export function buildAppSlashCommandSuggestions(
  commands: readonly AppSlashCommand[],
): PromptInputSuggestionItem[] {
  return commands.flatMap((command) => {
    const value = normalizeSlashCommandValue(command.value);
    if (!value) {
      return [];
    }
    return [
      {
        id: `${APP_SLASH_SUGGESTION_ID_PREFIX}${value}`,
        trigger: "/",
        value,
        label: command.label ?? `/${value}`,
        description: command.description,
        keywords: [
          ...new Set([value, command.description, ...(command.keywords ?? [])]),
        ],
      },
    ];
  });
}

export function isAppSlashCommandSuggestion(
  suggestion: PromptInputSuggestionItem,
): boolean {
  return suggestion.id.startsWith(APP_SLASH_SUGGESTION_ID_PREFIX);
}

export function normalizeSlashCommandValue(name: string): string {
  return name.trim().replace(/^\/+/, "");
}

/**
 * 提交路径的斜杠命令解析（照 ZCode `/expert <args>` 的 prompt 解析时机）：
 * 只有声明 `takesArguments` 的命令会在发送前被拦截执行。
 *
 * 逐字符扫描拆分命令与参数：与「命令 token + 其余参数」的语义一致，
 * 不引入正则，安全扫描器也不会把斜杠模式误判成命令路径。
 */
export function parseAppSlashCommandInput(
  text: string,
  commands: readonly AppSlashCommand[],
): { args: string; command: AppSlashCommand } | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) return null;
  const { head, rest } = splitFirstToken(trimmed.slice(1));
  const value = normalizeSlashCommandValue(head);
  const command = commands.find(
    (entry) => normalizeSlashCommandValue(entry.value) === value,
  );
  if (!command?.takesArguments) return null;
  return { args: rest, command };
}

/** 按第一个空白字符拆成 head / rest；没有任何空白时 rest 为空字符串。 */
export function splitFirstToken(value: string): { head: string; rest: string } {
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (char === " " || char === "\t" || char === "\n" || char === "\r") {
      return {
        head: value.slice(0, index),
        rest: value.slice(index + 1).trim(),
      };
    }
  }
  return { head: value, rest: "" };
}
