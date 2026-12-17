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
 * 编辑器还原节点时保留每个标记的原始范围，发送与复制始终使用原文。
 */

const LINK_MENTION_MARKDOWN_PATTERN =
  /\[((?:\\.|[^\\\]])*)\]\((?:<((?:\\.|[^>])*?)>|((?:\\.|[^)])*))\)/g;
const INLINE_MENTION_TOKEN_PATTERN =
  /(^|\s|(?<=[\p{Script=Han}\u3000-\u303f\uff00-\uffef])(?=@))(\$[\p{L}\p{N}_.:-]+|\/[\p{L}\p{N}_.:-]+|@+[\p{L}\p{N}_.:-]+)(?=$|\s|[，。！？、；])/gu;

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

export interface MentionRange {
  start: number;
  end: number;
  part: Exclude<MentionTextPart, { type: "text" }>;
  /**
   * 节点要保存的 canonical 文本。
   * 旧草稿里的 `@@name` / `@[label](path)` 显示时只保留一个触发符，
   * 但范围仍覆盖原文；恢复为编辑器节点后发送/复制必须输出单个触发符，
   * 否则历史草稿会把重复 @ 永久带进新消息。
   */
  canonical: string;
}

/** 旧草稿中的重复触发符只保留一次，原文偏移仍按原文本计算。 */
export function mentionRanges(content: string): MentionRange[] {
  const ranges: MentionRange[] = [];
  const inline = (start: number, end: number) => {
    const segment = content.slice(start, end);
    for (const match of segment.matchAll(INLINE_MENTION_TOKEN_PATTERN)) {
      let token = match[2]!;
      const offset = start + match.index + (match[1]?.length ?? 0);
      // 与输入触发规则一致，紧邻中文的邮箱地址不当作引用。
      if (token.startsWith("@") && /\S\.\S/.test(token) && /\p{Script=Han}/u.test(content[offset - 1] ?? "")) continue;
      if (token.startsWith("@@")) token = token.replace(/^@+/, "@");
      const type = token.startsWith("$") ? "skill" : token.startsWith("/") ? "command" : "mention";
      const label = token.slice(1);
      ranges.push({ start: offset, end: offset + match[2]!.length, part: { type, label }, canonical: token });
    }
  };
  let cursor = 0;
  for (const match of content.matchAll(LINK_MENTION_MARKDOWN_PATTERN)) {
    const destination = match[2] ?? match[3] ?? "";
    const label = unescapeMarkdownText(match[1] ?? "").replace(/^@+/, "");
    if (!label || !destination || /^(?:https?:|mailto:|#)/i.test(destination)) continue;
    let start = match.index;
    // 旧草稿可能在 Markdown 文件前额外带有触发符。
    while (start > cursor && content[start - 1] === "@") start--;
    inline(cursor, start);
    const part: MentionRange["part"] = label.startsWith("$")
      ? { type: "skill", label: label.slice(1) }
      : isDirectoryMentionDestination(destination)
        ? { type: "directory", label }
        : { type: "file", label, href: destination.replace(/\\([\\()[\]<>])/g, "$1") };
    cursor = match.index + match[0].length;
    // 前置 @ 已并入范围，canonical 只输出链接本体，避免恢复后发送带 @@。
    ranges.push({ start, end: cursor, part, canonical: content.slice(match.index, cursor) });
  }
  inline(cursor, content.length);
  return ranges;
}

export function parseMentionMarkdown(content: string): MentionTextPart[] {
  const parts: MentionTextPart[] = [];
  let cursor = 0;
  for (const { start, end, part } of mentionRanges(content)) {
    if (start > cursor) parts.push({ type: "text", text: content.slice(cursor, start) });
    parts.push(part);
    cursor = end;
  }
  if (cursor < content.length) parts.push({ type: "text", text: content.slice(cursor) });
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
  if (!content.includes("[") && !content.includes("$") && !content.includes("@") && !content.includes("/")) {
    return [{ type: "text", text: content }];
  }
  const parts = parseMentionMarkdown(content);
  return parts.length > 0 ? parts : [{ type: "text", text: content }];
}
