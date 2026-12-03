/**
 * 命令中心搜索的纯函数层（照 ZCode `command-center/CommandCenterDialog.tsx`
 * 的 resolveQueryScope / matchesCommand / filterWorkspaceFileEntries 与
 * `commandCenterSearchHistory.ts`）。
 *
 * Vela 没有 cmdk 与正文全文索引，因此会话分区只按标题 + 项目名过滤
 * （ZCode 的 searchSnippet 依赖 taskIndexRepo.searchable_text，Vela 没有该表）。
 * 纯函数独立成文件以守住 600 行上限，并便于单测钉住语义。
 */
export type CommandCenterScope = "all" | "commands" | "conversations" | "files";

export const COMMAND_CENTER_LIMITS = {
  section: 3,
  command: 80,
  conversation: 80,
  file: 80,
} as const;

export interface CommandCenterSearchCommand {
  id: string;
  title: string;
  keywords: readonly string[];
}

/** 照 ZCode resolveQueryScope：`>` 命令、`#` 会话、`@` 文件。 */
export function resolveQueryScope(rawQuery: string): {
  query: string;
  scope: CommandCenterScope;
  explicitScope: boolean;
} {
  const trimmed = rawQuery.trimStart();
  const prefix = trimmed[0];
  if (prefix === ">") {
    return { query: trimmed.slice(1).trimStart(), scope: "commands", explicitScope: true };
  }
  if (prefix === "#") {
    return { query: trimmed.slice(1).trimStart(), scope: "conversations", explicitScope: true };
  }
  if (prefix === "@") {
    return { query: trimmed.slice(1).trimStart(), scope: "files", explicitScope: true };
  }
  return { query: rawQuery.trim(), scope: "all", explicitScope: false };
}

/** 照 ZCode scopeToPrefix：从分区回到输入前缀（搜索历史 chip 用）。 */
export function scopeToPrefix(scope: CommandCenterScope): string {
  switch (scope) {
    case "commands":
      return ">";
    case "conversations":
      return "#";
    case "files":
      return "@";
    default:
      return "";
  }
}

/** 照 ZCode matchesCommand：title + keywords 的多 token AND（大小写不敏感）。 */
export function matchesCommand(
  command: CommandCenterSearchCommand,
  query: string,
): boolean {
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized) return true;
  const searchText = `${command.title} ${command.keywords.join(" ")}`.toLocaleLowerCase();
  return normalized
    .split(/\s+/)
    .filter(Boolean)
    .every((part) => searchText.includes(part));
}

/** 照 ZCode filterWorkspaceFileEntries：文件名 + 相对路径多 token AND。 */
export function matchesWorkspaceFile(
  entry: { name: string; relativePath: string; type: string },
  query: string,
): boolean {
  if (entry.type !== "file") return false;
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized) return false;
  const searchText = `${entry.name} ${entry.relativePath}`.toLocaleLowerCase();
  return normalized
    .split(/\s+/)
    .filter(Boolean)
    .every((part) => searchText.includes(part));
}

/** 会话按标题 + 项目名过滤（Vela 降级：无正文 snippet）。 */
export function matchesConversation(
  session: { title: string; projectName: string },
  query: string,
): boolean {
  const normalized = query.normalize("NFKC").trim().toLocaleLowerCase();
  const tokens = normalized.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const haystack = `${session.title} ${session.projectName}`.normalize("NFKC").toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

/**
 * 命中高亮区间（照 ZCode `quickpick/HighlightedMatchText.tsx` 的
 * `findTextMatchRanges`）：多 token 全量命中、重叠区间合并。
 * 放在纯函数层是为了可单测；`HighlightedMatchText` 只负责渲染。
 */
export interface TextMatchRange {
  start: number;
  end: number;
}

function getQueryParts(query: string): string[] {
  const seen = new Set<string>();
  return query
    .trim()
    .toLocaleLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .filter((part) => {
      if (seen.has(part)) return false;
      seen.add(part);
      return true;
    });
}

export function findTextMatchRanges(
  text: string,
  query: string,
): TextMatchRange[] {
  const parts = getQueryParts(query);
  if (parts.length === 0 || text.length === 0) return [];

  const normalizedText = text.toLocaleLowerCase();
  const ranges: TextMatchRange[] = [];
  for (const part of parts) {
    let searchIndex = 0;
    while (searchIndex < normalizedText.length) {
      const matchIndex = normalizedText.indexOf(part, searchIndex);
      if (matchIndex === -1) break;
      ranges.push({ start: matchIndex, end: matchIndex + part.length });
      searchIndex = matchIndex + part.length;
    }
  }

  // 先按起点排序，再把相邻/重叠区间合并成一个 <mark>。
  const sorted = [...ranges].sort(
    (left, right) => left.start - right.start || left.end - right.end,
  );
  const merged: TextMatchRange[] = [];
  for (const range of sorted) {
    const last = merged.at(-1);
    if (!last || range.start > last.end) {
      merged.push({ ...range });
      continue;
    }
    last.end = Math.max(last.end, range.end);
  }
  return merged;
}
