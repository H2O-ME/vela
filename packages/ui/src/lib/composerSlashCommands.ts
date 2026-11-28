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
  run: () => void | Promise<boolean>;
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
        keywords: [...new Set([value, command.description, ...(command.keywords ?? [])])],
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
