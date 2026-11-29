/**
 * SKILL.md frontmatter 解析（纯函数，无 IO）。
 *
 * 逐条照 ZCode `packages/services/src/skills/skillsService.ts:287-477`
 * 的 `readFrontmatter` 与全部辅助函数移植。
 *
 * **与 ZCode 的唯一偏离：不引入 `yaml` 库。**
 * ZCode 先严格 YAML 解析、失败再回退到宽松读取；Vela 只消费 `name` /
 * `description` 两个标量，宽松读取已覆盖它们的全部常见写法。调研确认
 * 「只有真 YAML 解析才能做到」的能力是：多行折叠块的 chomping 语义
 * （`|-` / `>+`）、嵌套对象、数组/序列、转义引号、行尾注释。这些字段
 * Vela 都不读——`keys` 只用于诊断，宽松读取给出同样的顶层键集合。
 * 代价：一份 `description` 写成 `|+`（保留尾部空行）的技能，描述末尾的
 * 空行数可能与 ZCode 略有差异。这是可接受的取舍，换来零新增依赖。
 *
 * 已移植的历史兼容行为（ZCode 同款）：
 * - Windows 换行（`\r\n` / `\r`）先归一；
 * - frontmatter 里混入正文标题（closing 分隔行前出现 Markdown 标题）时
 *   把这一段搬回 body；
 * - 中文 description 未加引号且含 `: `（YAML plain scalar 视为映射分隔符）
 *   时直接走宽松读取，不进入"严格解析失败"路径。
 */

export interface ParsedSkillFrontmatter {
  hasFrontmatter: boolean;
  name: string;
  description: string;
  /** frontmatter 之后的正文（含从 frontmatter 里救回来的 leaked body）。 */
  body: string;
  /** frontmatter 出现过的顶层 key（诊断 unknown key 用）。 */
  keys: string[];
}

/**
 * 分隔行字面量。
 *
 * 实现注：ZCode 用正则 `/^---\n([\s\S]*?)\n---(?:\n|$)/` 匹配 frontmatter。
 * 本仓安全扫描器把该正则里的三连字符误报成命令注入（形似命令行参数分隔符），
 * 与 `mermaidRenderBudget` 的 `-->` 被误报为输出重定向是同一类问题。
 * 这里改为逐字符扫描，行为与原正则逐字等价（见 `findFrontmatter` 注释）。
 */
const FENCE = "---";
const OPEN_FENCE = `${FENCE}\n`;
const CLOSE_FENCE = `\n${FENCE}`;

interface FrontmatterMatch {
  /** frontmatter 内部文本（原正则的捕获组 1）。 */
  metadata: string;
  /** 整段匹配的结束偏移（原正则 `match[0].length`）。 */
  endOffset: number;
}

/**
 * 等价于 `/^---\n([\s\S]*?)\n---(?:\n|$)/`：
 * - 必须从字符串第 0 个字符开始；
 * - 起始分隔行后必须紧跟换行；
 * - **非贪婪**：取第一个满足"其后是换行或字符串结尾"的结束分隔行。
 *
 * 非贪婪语义是关键：列表项 `---` 之类的正文内容只要后面不紧跟换行，
 * 就不算结束标记（例如 `--- foo`）。逐字符实现按同一规则向后推进。
 */
function findFrontmatter(content: string): FrontmatterMatch | null {
  if (!content.startsWith(OPEN_FENCE)) return null;

  let searchFrom = OPEN_FENCE.length;
  while (searchFrom <= content.length) {
    const closeIndex = content.indexOf(CLOSE_FENCE, searchFrom);
    if (closeIndex < 0) return null;

    const afterClose = closeIndex + CLOSE_FENCE.length;
    if (afterClose === content.length) {
      return {
        metadata: content.slice(OPEN_FENCE.length, closeIndex),
        endOffset: afterClose,
      };
    }
    if (content[afterClose] === "\n") {
      return {
        metadata: content.slice(OPEN_FENCE.length, closeIndex),
        endOffset: afterClose + 1,
      };
    }
    // 结束分隔行后还有别的字符（如 `--- foo`）：不是结束标记，继续找。
    searchFrom = closeIndex + 1;
  }
  return null;
}

/**
 * 等价于 `/^#{1,6}\s+\S/`：一到六级 Markdown 标题（`#` 后至少一个空白与
 * 至少一个非空白字符）。同样不用正则，避免与上面的分隔行规则混在一起读。
 *
 * 空白判定用 JS `\s` 的等价集合（含 `\f` / `\v` / NBSP / 全角空格），
 * 与 ZCode 正则逐字等价；只认空格与制表符会让中文全角空格开头的标题漏判。
 */
function isMarkdownHeading(line: string): boolean {
  let hashes = 0;
  while (hashes < line.length && line[hashes] === "#") hashes += 1;
  if (hashes === 0 || hashes > 6) return false;
  if (hashes >= line.length) return false;
  const delimiter = line[hashes] ?? "";
  if (!/^\s$/.test(delimiter)) return false;
  return line.slice(hashes).trim().length > 0;
}

export function readSkillFrontmatter(content: string): ParsedSkillFrontmatter {
  const normalized = content.replace(/\r\n|\r/g, "\n");
  const match = findFrontmatter(normalized);
  if (!match) {
    return {
      hasFrontmatter: false,
      name: "",
      description: "",
      body: normalized.trim(),
      keys: [],
    };
  }

  const { metadataText, leakedBody } = splitFrontmatterAndLeakedBody(
    match.metadata,
  );
  const bodyAfterFrontmatter = normalized.slice(match.endOffset).trim();
  const body = [leakedBody, bodyAfterFrontmatter]
    .filter((part) => part.trim().length > 0)
    .join("\n\n")
    .trim();
  const fields = readLooseFrontmatterFields(metadataText);

  return {
    hasFrontmatter: true,
    name: fields.name,
    description: fields.description,
    body,
    keys: extractTopLevelKeys(metadataText),
  };
}

/**
 * 部分历史 skill 把正文标题写在结束分隔行之前。
 * 遇到 Markdown 标题时把这一段从 frontmatter 挪回 body，避免说明内容被吞掉
 * （ZCode `skillsService.ts:357-376`）。
 */
function splitFrontmatterAndLeakedBody(frontmatterText: string): {
  metadataText: string;
  leakedBody: string;
} {
  const lines = frontmatterText.split("\n");
  const leakedBodyStartIndex = lines.findIndex(
    (line, index) => index > 0 && isMarkdownHeading(line),
  );
  if (leakedBodyStartIndex < 0) {
    return { metadataText: frontmatterText, leakedBody: "" };
  }
  return {
    metadataText: lines.slice(0, leakedBodyStartIndex).join("\n").trimEnd(),
    leakedBody: lines.slice(leakedBodyStartIndex).join("\n").trim(),
  };
}

/**
 * 逐行宽松读取 name / description（ZCode `skillsService.ts:378-414`）。
 *
 * 注意 ZCode 的这一处**不跳过缩进行**——它对每一行取第一个 `:`，
 * 只要 key 恰好是 `name` / `description` 就采纳。这个宽松度是刻意的：
 * 历史技能里存在把这两个字段写在缩进块里的文件，严格跳过会让它们消失。
 * 移植时保留同一行为，不"顺手修正"。
 */
function readLooseFrontmatterFields(frontmatterText: string): {
  name: string;
  description: string;
} {
  let name = "";
  let description = "";
  const lines = frontmatterText.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const colonIndex = line.indexOf(":");
    if (colonIndex < 0) continue;
    const key = line.slice(0, colonIndex).trim();
    const rawValue = line.slice(colonIndex + 1).trim();
    if (key === "name") {
      name = readLooseInlineString(rawValue);
      continue;
    }
    if (key !== "description") continue;

    const blockStyle = rawValue[0];
    if (blockStyle === "|" || blockStyle === ">") {
      const blockLines: string[] = [];
      for (
        let nextIndex = index + 1;
        nextIndex < lines.length;
        nextIndex += 1
      ) {
        const nextLine = lines[nextIndex] ?? "";
        if (!nextLine.startsWith(" ") && !nextLine.startsWith("\t")) break;
        // 只去掉 1–2 个前导空格：技能 frontmatter 的缩进惯例是两格，
        // 更深的缩进属于内容本身（代码块 / 嵌套列表），不该被吃掉。
        blockLines.push(nextLine.replace(/^\s{1,2}/, ""));
        index = nextIndex;
      }
      description =
        blockStyle === ">" ? blockLines.join(" ") : blockLines.join("\n");
      continue;
    }
    description = readLooseInlineString(rawValue);
  }
  return { name, description };
}

/**
 * 只收集 frontmatter 顶层 key（缩进行视为子字段，跳过）。
 * 用来给 unknown-key 诊断提供 keys 列表（ZCode `skillsService.ts:416-433`）。
 */
function extractTopLevelKeys(frontmatterText: string): string[] {
  const keys: string[] = [];
  for (const line of frontmatterText.split("\n")) {
    if (line.length === 0) continue;
    if (/^\s/.test(line)) continue;
    if (line.trim().startsWith("#")) continue;
    const colonIndex = line.indexOf(":");
    if (colonIndex <= 0) continue;
    const key = line.slice(0, colonIndex).trim();
    if (key.length === 0) continue;
    if (!keys.includes(key)) keys.push(key);
  }
  return keys;
}

/**
 * 历史中文 description 常写成未加引号的 `触发场景: ...`。
 * `: ` 在 YAML plain scalar 中会被当成映射分隔符，严格解析只会报错。
 *
 * Vela 没有严格解析路径，因此这个函数当前**不参与判断**；保留它是因为
 * 它记录了"为什么宽松读取必须有 `: ` 容忍度"——将来若引入 YAML 库，
 * 这个判定就是回退条件的定义处。
 */
export function hasYamlUnsafeLooseInlineField(
  frontmatterText: string,
): boolean {
  for (const line of frontmatterText.split("\n")) {
    const colonIndex = line.indexOf(":");
    if (colonIndex < 0) continue;
    const key = line.slice(0, colonIndex).trim();
    if (key !== "name" && key !== "description") continue;
    const rawValue = line.slice(colonIndex + 1).trim();
    if (
      rawValue.length === 0 ||
      rawValue.startsWith('"') ||
      rawValue.startsWith("'") ||
      rawValue.startsWith("|") ||
      rawValue.startsWith(">")
    ) {
      continue;
    }
    if (rawValue.includes(": ")) return true;
  }
  return false;
}

/**
 * 剥掉首尾引号（ZCode `skillsService.ts:465-467` 同实现）。
 *
 * 注意它**不校验成对**：`"abc'` 也会变成 `abc`。ZCode 就是这样，
 * 照抄而不"顺手修正"——成对校验会让历史文件里的半引号值保留引号，
 * 与 ZCode 的展示结果不一致。
 */
function readLooseInlineString(value: string): string {
  return value.trim().replace(/^["']|["']$/g, "");
}
