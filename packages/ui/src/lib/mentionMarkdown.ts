/**
 * 提及 markdown 的构建与解析（移植 ZCode `mentions/mentionMarkdown.ts`
 * 的文件/技能两类，与 Vela 数据面一致的部分）。
 *
 * 序列化形态（与 ZCode 同构）：
 * - 文件：`[label](./relative/path)`（裸路径补 `./` 前缀，避免被
 *   Streamdown/harden 当自定义协议拦截）；
 * - 技能：`[$label](./skill/path)`（无路径时退化为内联 `$label`）。
 *
 * 解析 `parseMentionMarkdown` 把链接型与内联 token
 * （`$skill` / `@path` / `/cmd`）还原为结构化 part，供消息气泡渲染芯片。
 * Vela 无 Lexical 编辑器与 node 层：解析只服务已发送消息的展示重建。
 */

const LINK_MENTION_MARKDOWN_PATTERN =
  /\[((?:\\.|[^\\\]])*)\]\((?:<((?:\\.|[^>])*?)>|((?:\\.|[^)])*))\)/g;
const INLINE_MENTION_TOKEN_PATTERN =
  /(^|\s)(\$[a-zA-Z0-9._-]+|\/[a-zA-Z0-9._-]+|@[a-zA-Z0-9._-]+)(?=$|\s)/g;

function escapeMarkdownLabel(label: string): string {
  return label.replaceAll("\\", "\\\\").replaceAll("[", "\\[").replaceAll("]", "\\]");
}

function escapeMarkdownDestination(destination: string): string {
  return destination.replaceAll("\\", "\\\\").replaceAll(">", "\\>");
}

function unescapeMarkdownText(text: string): string {
  let result = "";
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === "\\" && index + 1 < text.length) {
      result += text[index + 1];
      index += 1;
      continue;
    }
    result += text[index];
  }
  return result;
}

function normalizeMarkdownDestination(destination: string): string {
  if (
    destination.startsWith("/") ||
    destination.startsWith("./") ||
    destination.startsWith("../") ||
    destination.startsWith("#") ||
    /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(destination)
  ) {
    return destination;
  }
  return `./${destination}`;
}

export function buildFileMentionMarkdown(
  relativePath: string,
  label: string,
  kind: "file" | "directory" = "file",
): string {
  const normalized =
    kind === "directory"
      ? `${relativePath.replace(/[\\/]+$/, "")}/`
      : relativePath;
  return `[${escapeMarkdownLabel(label)}](${escapeMarkdownDestination(
    normalizeMarkdownDestination(normalized),
  )})`;
}

export function buildSkillMentionMarkdown(
  label: string,
  skillPath?: string,
): string {
  if (!skillPath) return `$${label}`;
  return `[${escapeMarkdownLabel(`$${label}`)}](${escapeMarkdownDestination(
    normalizeMarkdownDestination(skillPath),
  )})`;
}

export type MentionTextPart =
  | { type: "text"; text: string }
  | { type: "file"; label: string; href: string }
  | { type: "directory"; label: string }
  | { type: "skill"; label: string }
  | { type: "command"; label: string }
  | { type: "mention"; label: string };

function isDirectoryMentionDestination(destination: string): boolean {
  return /[\\/]$/.test(destination);
}

function parseInlineMentionTokens(segment: string): MentionTextPart[] {
  const parts: MentionTextPart[] = [];
  INLINE_MENTION_TOKEN_PATTERN.lastIndex = 0;
  let cursor = 0;
  for (const match of segment.matchAll(INLINE_MENTION_TOKEN_PATTERN)) {
    const prefix = match[1] ?? "";
    const token = match[2] ?? "";
    if (!token) continue;
    const matchStart = match.index ?? 0;
    const tokenStart = matchStart + prefix.length;
    if (tokenStart > cursor) {
      parts.push({ type: "text", text: segment.slice(cursor, tokenStart) });
    }
    if (token.startsWith("$")) {
      parts.push({ type: "skill", label: token.slice(1) });
    } else if (token.startsWith("/")) {
      parts.push({ type: "command", label: token.slice(1) });
    } else if (token.startsWith("@")) {
      parts.push({ type: "mention", label: token.slice(1) });
    } else {
      parts.push({ type: "text", text: token });
    }
    cursor = tokenStart + token.length;
  }
  if (cursor < segment.length) {
    parts.push({ type: "text", text: segment.slice(cursor) });
  }
  return parts;
}

export function parseMentionMarkdown(content: string): MentionTextPart[] {
  const parts: MentionTextPart[] = [];
  LINK_MENTION_MARKDOWN_PATTERN.lastIndex = 0;
  let cursor = 0;

  for (const match of content.matchAll(LINK_MENTION_MARKDOWN_PATTERN)) {
    const fullMatch = match[0] ?? "";
    const label = match[1] ? unescapeMarkdownText(match[1]) : "";
    const destination = match[2] ?? match[3] ?? "";
    const matchStart = match.index ?? 0;
    if (matchStart > cursor) {
      parts.push(...parseInlineMentionTokens(content.slice(cursor, matchStart)));
    }
    if (label.startsWith("$")) {
      parts.push({ type: "skill", label: label.slice(1) });
    } else if (isDirectoryMentionDestination(destination)) {
      parts.push({
        type: "directory",
        label: label.startsWith("@") ? label.slice(1) : label,
      });
    } else {
      parts.push({
        type: "file",
        label: label.startsWith("@") ? label.slice(1) : label,
        href: destination.replace(/\\([\\()[\]<>])/g, "$1"),
      });
    }
    cursor = matchStart + fullMatch.length;
  }

  if (cursor < content.length) {
    parts.push(...parseInlineMentionTokens(content.slice(cursor)));
  }
  return parts;
}

/** 技能可读标题（照 ZCode `formatSkillMentionDisplayLabel`）：连字符/下划线
 * 切词后首字母大写，如 `code-review` → `Code Review`；已含空格的可读名原样保留。 */
export function formatSkillMentionDisplayLabel(label: string): string {
  const trimmed = label.trim();
  if (!trimmed) {
    return label;
  }
  if (trimmed.includes(" ") && !trimmed.includes("-") && !trimmed.includes("_")) {
    return trimmed;
  }
  const words = trimmed.split(/[-_]/).filter(Boolean);
  if (words.length === 0) {
    return label;
  }
  return words
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}

/**
 * 把纯文本模板里的 mention 占位还原为结构化 part 序列。
 * 无 mention 时返回单 text part（调用方直接渲染原文本）。
 */
export function mentionTextParts(content: string): MentionTextPart[] {
  if (!content.includes("[") && !content.includes("$") && !content.includes("@")) {
    return [{ type: "text", text: content }];
  }
  const parts = parseMentionMarkdown(content);
  return parts.length > 0 ? parts : [{ type: "text", text: content }];
}
