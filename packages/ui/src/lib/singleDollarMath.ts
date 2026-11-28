/**
 * 单美元行内公式的误判防护（照 ZCode `components/ai-elements/message.tsx` 的
 * `normalizeMessageSingleDollarMath` 宿主化移植）。
 *
 * @streamdown/math 默认不解析 `$...$`，聊天消息需要兼容常见 LaTeX 输出；
 * 但开启 `singleDollarTextMath` 后，`$5 ... $10`、`$HOME ... $PATH` 这类
 * 普通文本会被误当成公式。这里的规则：仅当 `$...$` 的内容"看起来真的是
 * 数学"（TeX 命令 / 数学符号 / 单个标识符）才保留原样，否则把 `$` 转义成
 * `\$`，让后续扫描继续按普通文本处理。`$5-$10` 这类紧凑价格区间只转义
 * 当前 `$`，整段保留美元符号。
 *
 * 归一化跳过代码围栏（三个反引号/三个波浪线）与行内代码，其中的 `$` 永不处理。
 * 纯字符串处理模块：没有任何进程、命令或网络副作用。
 */

const MATH_SYNTAX_CHARS = new Set(
  "\\\\{}^_=+*/<>|()[]-∇∂∫∑√∞≈≠≤≥±×÷".split("").concat("πΠ".split("")),
);
const GREEK_LOWER_START = "α".charCodeAt(0);
const GREEK_LOWER_END = "ω".charCodeAt(0);
const GREEK_UPPER_START = "Α".charCodeAt(0);
const GREEK_UPPER_END = "Ω".charCodeAt(0);

function containsMathSyntaxChar(text: string): boolean {
  for (const char of text) {
    const code = char.charCodeAt(0);
    if (MATH_SYNTAX_CHARS.has(char)) return true;
    if (code >= GREEK_LOWER_START && code <= GREEK_LOWER_END) return true;
    if (code >= GREEK_UPPER_START && code <= GREEK_UPPER_END) return true;
  }
  return false;
}

const markdownFencePattern = /^(?: {0,3})(`{3,}|~{3,})/;
const simpleMathIdentifierPattern = /^(?:[A-Za-z]|[a-z][A-Za-z0-9]{1,2}|\d+(?:\.\d+)?)$/;
const compactCurrencyRangePrefixPattern = /^(?:\d[\d,]*(?:\.\d+)?|\.\d+)[+\-*/]$/;
const compactCurrencyAmountStartPattern = /^(?:\d|\.\d)/;
const letterAfterBackslashPattern = /^\\[A-Za-z]/;

function isEscapedMarkdownCharacter(text: string, index: number): boolean {
  let slashCount = 0;
  for (let cursor = index - 1; cursor >= 0 && text[cursor] === "\\"; cursor--) {
    slashCount++;
  }
  return slashCount % 2 === 1;
}

function getMarkdownFence(line: string): { marker: string; length: number } | null {
  const match = markdownFencePattern.exec(line);
  if (!match) return null;
  const sequence = match[1] ?? "";
  return { marker: sequence[0] ?? "", length: sequence.length };
}

function isSingleDollarDelimiter(text: string, index: number): boolean {
  return (
    text[index] === "$" &&
    text[index - 1] !== "$" &&
    text[index + 1] !== "$" &&
    !isEscapedMarkdownCharacter(text, index)
  );
}

function findClosingSingleDollarDelimiter(text: string, startIndex: number): number {
  for (let index = startIndex; index < text.length; index++) {
    if (isSingleDollarDelimiter(text, index)) return index;
  }
  return -1;
}

function isLikelySingleDollarMath(content: string): boolean {
  if (!content || content !== content.trim() || /[\r\n]/.test(content)) return false;
  // TeX 命令（反斜杠 + 字母）或数学符号字符都视为公式内容。
  if (letterAfterBackslashPattern.test(content) || containsMathSyntaxChar(content)) return true;
  if (!/\s/.test(content) && simpleMathIdentifierPattern.test(content)) return true;
  return false;
}

function isLikelyCompactCurrencyRangeText(
  text: string,
  closingIndex: number,
  content: string,
): boolean {
  if (!compactCurrencyRangePrefixPattern.test(content)) return false;
  return compactCurrencyAmountStartPattern.test(text.slice(closingIndex + 1));
}

function normalizeSingleDollarMathInText(text: string): string {
  if (!text.includes("$")) return text;

  let output = "";
  for (let index = 0; index < text.length; index++) {
    if (!isSingleDollarDelimiter(text, index)) {
      output += text[index];
      continue;
    }
    const closingIndex = findClosingSingleDollarDelimiter(text, index + 1);
    if (closingIndex === -1) {
      output += text[index];
      continue;
    }
    const content = text.slice(index + 1, closingIndex);
    if (isLikelyCompactCurrencyRangeText(text, closingIndex, content)) {
      // `$5-$10` 的第二个 `$` 会被误当成公式闭合符；只转义当前 `$`。
      output += "\\$";
      continue;
    }
    if (isLikelySingleDollarMath(content)) {
      output += text.slice(index, closingIndex + 1);
      index = closingIndex;
      continue;
    }
    // `$5 ... $10` / `$HOME ... $PATH`：转义当前 `$`，后续 `$` 继续按原文本扫描。
    output += "\\$";
  }
  return output;
}

function normalizeSingleDollarMathOutsideInlineCode(line: string): string {
  let output = "";
  let cursor = 0;
  while (cursor < line.length) {
    const codeStart = line.indexOf("`", cursor);
    if (codeStart === -1) {
      output += normalizeSingleDollarMathInText(line.slice(cursor));
      break;
    }
    output += normalizeSingleDollarMathInText(line.slice(cursor, codeStart));

    let codeFenceEnd = codeStart + 1;
    while (line[codeFenceEnd] === "`") codeFenceEnd++;
    const codeMarker = line.slice(codeStart, codeFenceEnd);
    const codeEnd = line.indexOf(codeMarker, codeFenceEnd);
    if (codeEnd === -1) {
      output += normalizeSingleDollarMathInText(line.slice(codeStart));
      break;
    }
    output += line.slice(codeStart, codeEnd + codeMarker.length);
    cursor = codeEnd + codeMarker.length;
  }
  return output;
}

export function normalizeMessageSingleDollarMath(markdown: string): string {
  if (!markdown.includes("$")) return markdown;

  let output = "";
  let cursor = 0;
  let activeFence: { marker: string; length: number } | null = null;
  while (cursor < markdown.length) {
    const newlineIndex = markdown.indexOf("\n", cursor);
    const lineEnd = newlineIndex === -1 ? markdown.length : newlineIndex;
    const line = markdown.slice(cursor, lineEnd);
    const newline = newlineIndex === -1 ? "" : "\n";
    const fence = getMarkdownFence(line);

    if (activeFence) {
      output += line + newline;
      if (fence && fence.marker === activeFence.marker && fence.length >= activeFence.length) {
        activeFence = null;
      }
    } else {
      output += normalizeSingleDollarMathOutsideInlineCode(line) + newline;
      if (fence) activeFence = fence;
    }
    cursor = lineEnd + newline.length;
  }
  return output;
}
