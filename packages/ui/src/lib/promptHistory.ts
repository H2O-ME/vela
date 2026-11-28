/**
 * 输入历史回溯（照 ZCode `lib/promptHistory.ts` + `promptHistoryStorage.ts`，
 * 存储键前缀换成 `vela.`、作用域沿用 composer 草稿的 scope 约定）。
 * 上键召回上一条已发送输入，下键回到最新；条目按 trim 去重连续重复，上限 30。
 */

export const MAX_PROMPT_HISTORY = 30;

const KEY_PREFIX = "vela.chat-prompt-history:";

type PromptHistoryDirection = "up" | "down";

export interface PromptHistoryNavigationResult {
  nextIndex: number | null;
  nextValue: string;
  shouldHandle: boolean;
}

export function appendPromptHistoryEntry(
  entries: readonly string[],
  entry: string,
  limit = MAX_PROMPT_HISTORY,
): string[] {
  const trimmed = entry.trim();
  if (!trimmed) return [...entries];

  // 连续发送相同输入会让上键重复命中同一条；只比较 trim 后的最后一条，
  // 不误删 A、B、A 这类非连续重复历史。
  if (entries.at(-1)?.trim() === trimmed) return [...entries];

  const normalizedLimit = Math.max(1, Math.trunc(limit));
  return [...entries, trimmed].slice(-normalizedLimit);
}

export function navigatePromptHistory(
  entries: readonly string[],
  currentIndex: number | null,
  direction: PromptHistoryDirection,
): PromptHistoryNavigationResult {
  if (entries.length === 0) {
    return { nextIndex: currentIndex, nextValue: "", shouldHandle: false };
  }

  if (direction === "up") {
    const nextIndex = currentIndex === null ? entries.length - 1 : Math.max(currentIndex - 1, 0);
    return { nextIndex, nextValue: entries[nextIndex] ?? "", shouldHandle: true };
  }

  if (currentIndex === null) {
    return { nextIndex: entries.length - 1, nextValue: entries.at(-1) ?? "", shouldHandle: true };
  }

  // 已在最新一条：下键回空（回到未召回状态）。
  if (currentIndex >= entries.length - 1) {
    return { nextIndex: null, nextValue: "", shouldHandle: true };
  }

  const nextIndex = currentIndex + 1;
  return { nextIndex, nextValue: entries[nextIndex] ?? "", shouldHandle: true };
}

export function readPromptHistory(scope: string): string[] {
  try {
    const raw = window.localStorage.getItem(KEY_PREFIX + scope);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry): entry is string => typeof entry === "string")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0)
      .slice(-MAX_PROMPT_HISTORY);
  } catch {
    return [];
  }
}

export function writePromptHistory(scope: string, entries: readonly string[]): void {
  try {
    window.localStorage.setItem(KEY_PREFIX + scope, JSON.stringify(entries.slice(-MAX_PROMPT_HISTORY)));
  } catch {
    // 存储不可用（隐私模式等）：历史只是便利功能，静默放弃。
  }
}
