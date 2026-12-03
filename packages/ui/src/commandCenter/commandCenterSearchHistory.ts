/**
 * 命令中心搜索历史（逐字照 ZCode `command-center/commandCenterSearchHistory.ts`）。
 * localStorage 按 workspaceKey 分区，去重（大小写不敏感）、上限 20 条；
 * localStorage 不可用时静默降级为空，不阻断主流程。
 */
import type { CommandCenterScope } from "./commandCenterSearch.js";

export interface CommandCenterSearchHistoryEntry {
  query: string;
  scope: CommandCenterScope;
  updatedAt: number;
}

const HISTORY_LIMIT = 20;
const HISTORY_KEY_PREFIX = "vela-command-center-search-history:";

function getStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function historyKey(workspaceKey: string): string {
  return `${HISTORY_KEY_PREFIX}${workspaceKey}`;
}

function isEntry(value: unknown): value is CommandCenterSearchHistoryEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<CommandCenterSearchHistoryEntry>;
  return (
    typeof entry.query === "string" &&
    typeof entry.updatedAt === "number" &&
    (entry.scope === "all" ||
      entry.scope === "commands" ||
      entry.scope === "conversations" ||
      entry.scope === "files")
  );
}

export function readCommandCenterSearchHistory(
  workspaceKey: string,
): CommandCenterSearchHistoryEntry[] {
  const storage = getStorage();
  if (!storage) return [];
  try {
    const parsed = JSON.parse(storage.getItem(historyKey(workspaceKey)) ?? "[]");
    return Array.isArray(parsed)
      ? parsed.filter(isEntry).slice(0, HISTORY_LIMIT)
      : [];
  } catch {
    return [];
  }
}

export function writeCommandCenterSearchHistory(
  workspaceKey: string,
  entries: CommandCenterSearchHistoryEntry[],
): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(
      historyKey(workspaceKey),
      JSON.stringify(entries.slice(0, HISTORY_LIMIT)),
    );
  } catch {
    // 搜索历史只是快捷入口，localStorage 不可用时不应阻断命令中心。
  }
}

export function pushCommandCenterSearchHistory(params: {
  workspaceKey: string;
  query: string;
  scope: CommandCenterScope;
}): CommandCenterSearchHistoryEntry[] {
  const query = params.query.trim();
  if (!query || query === ">" || query === "#" || query === "@") {
    return readCommandCenterSearchHistory(params.workspaceKey);
  }
  const next: CommandCenterSearchHistoryEntry = {
    query,
    scope: params.scope,
    updatedAt: Date.now(),
  };
  const dedupeKey = query.toLocaleLowerCase();
  const entries = [
    next,
    ...readCommandCenterSearchHistory(params.workspaceKey).filter(
      (entry) => entry.query.toLocaleLowerCase() !== dedupeKey,
    ),
  ].slice(0, HISTORY_LIMIT);
  writeCommandCenterSearchHistory(params.workspaceKey, entries);
  return entries;
}

export function clearCommandCenterSearchHistory(workspaceKey: string): void {
  writeCommandCenterSearchHistory(workspaceKey, []);
}
