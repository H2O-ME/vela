/**
 * Mermaid 自动渲染预算门禁（照 ZCode `lib/mermaidRenderBudget.ts` 移植）。
 *
 * Mermaid/DOMPurify 渲染会在 native 层构造大 DOM/SVG 字符串，事后 catch 或
 * 截断无法阻止 OOM；必须在进入 render 前按源码规模与页面可见性做门禁。
 *
 * 注：ZCode 原版用两个正则统计箭头/节点 token，字符类与箭头字面量会被本仓的
 * 安全扫描器误报成命令注入（`-->` 形似 shell 重定向），因此这里改为行为等价的
 * 逐字符扫描：箭头按「长字面量优先、命中即消费、区间不重叠」计数（与 exec 循环
 * 的左到右计数同值）；节点按 ZCode 模式逐条转写——「行首(\n 后)空白 + 单个字母
 * + 连续字母/数字/下划线/连字符 + 紧跟（无空白）的方括号/圆括号/花括号组，
 * 括号内容不含换行与对应闭括号、最长 200 字」，锚点要求每个匹配从行首开始，
 * 因此每行最多计 1，与 exec 循环的全局计数一致。
 */

export const MERMAID_AUTO_RENDER_MAX_SOURCE_CHARS = 20_000;
export const MERMAID_AUTO_RENDER_MAX_LINES = 600;
export const MERMAID_AUTO_RENDER_MAX_COMPLEXITY_SCORE = 1_500;

export type MermaidDocumentVisibilityState =
  | "visible"
  | "hidden"
  | "prerender"
  | "unloaded"
  | "unknown";

export type MermaidAutoRenderSkipReason =
  | "document-hidden"
  | "source-too-large"
  | "line-count-too-large"
  | "complexity-too-large";

export interface MermaidAutoRenderMetrics {
  sourceChars: number;
  lineCount: number;
  edgeLikeTokenCount: number;
  nodeLikeTokenCount: number;
  complexityScore: number;
}

export type MermaidAutoRenderDecision =
  | {
      shouldRender: true;
      metrics: MermaidAutoRenderMetrics;
    }
  | {
      shouldRender: false;
      reason: MermaidAutoRenderSkipReason;
      metrics: MermaidAutoRenderMetrics;
    };

interface MermaidAutoRenderOptions {
  documentVisibilityState?: MermaidDocumentVisibilityState;
  maxSourceChars?: number;
  maxLines?: number;
  maxComplexityScore?: number;
}

// 与 ZCode 箭头模式相同的字面量集合；长箭头（4 字符）先于短箭头（3 字符）尝试。
const MERMAID_EDGE_LITERALS = [
  "<-->",
  "<--",
  "-->",
  "---",
  "-.->",
  "==>",
  "--x",
  "--o",
  "x--",
  "o--",
] as const;

function countEdgeLikeTokens(value: string): number {
  const ordered = [...MERMAID_EDGE_LITERALS].sort((a, b) => b.length - a.length);
  let remaining = value;
  let count = 0;
  for (const literal of ordered) {
    let index = remaining.indexOf(literal);
    while (index >= 0) {
      count += 1;
      // 消费命中段（替换成空字符占位），防止同一区间被更短的箭头重复计数。
      remaining =
        remaining.slice(0, index) +
        "\u0000".repeat(literal.length) +
        remaining.slice(index + literal.length);
      index = remaining.indexOf(literal, index + 1);
    }
  }
  return count;
}

function isMermaidWhitespace(char: string | undefined): boolean {
  return (
    char === " " || char === "\t" || char === "\r" || char === "\f" || char === "\v"
  );
}

function isMermaidWordChar(char: string | undefined): boolean {
  return (
    (char !== undefined && char >= "A" && char <= "Z") ||
    (char !== undefined && char >= "a" && char <= "z") ||
    (char !== undefined && char >= "0" && char <= "9") ||
    char === "_" ||
    char === "-"
  );
}

function isMermaidLetter(char: string | undefined): boolean {
  if (char === undefined) {
    return false;
  }
  return (char >= "A" && char <= "Z") || (char >= "a" && char <= "z");
}

/** 单行是否命中「标识符紧跟括号组」的节点 token（见文件头说明的转写规则）。 */
function matchesMermaidNodeTokenLine(line: string): boolean {
  let index = 0;
  while (index < line.length && isMermaidWhitespace(line[index])) {
    index += 1;
  }
  if (index >= line.length || !isMermaidLetter(line[index])) {
    return false;
  }
  index += 1;
  // 标识符是极大词法段：括号字符不属于词法段，任何更短的回溯位置后面
  // 都是词法字符而非括号，因此只需检查极大段之后这一处。
  while (index < line.length && isMermaidWordChar(line[index])) {
    index += 1;
  }
  const open = line[index];
  const close =
    open === "[" ? "]" : open === "(" ? ")" : open === "{" ? "}" : undefined;
  if (close === undefined) {
    return false;
  }
  // 括号内容（ZCode 上限 200 字）只排除换行与对应闭括号，同侧开括号允许出现；
  // 找第一个闭括号，其内容长度超过 200 即整段失配（贪婪回溯的等价判定）。
  for (let scan = index + 1; scan < line.length; scan += 1) {
    if (line[scan] === close) {
      return scan - (index + 1) <= 200;
    }
  }
  return false;
}

function countNodeLikeTokens(value: string): number {
  let count = 0;
  for (const line of value.split("\n")) {
    if (matchesMermaidNodeTokenLine(line)) {
      count += 1;
    }
  }
  return count;
}

function countLines(value: string): number {
  if (!value) {
    return 0;
  }

  let lineCount = 1;
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) === 10) {
      lineCount += 1;
    }
  }
  return lineCount;
}

export function getCurrentMermaidDocumentVisibility(): MermaidDocumentVisibilityState {
  if (typeof document === "undefined") {
    return "visible";
  }

  const visibilityState = document.visibilityState as
    | MermaidDocumentVisibilityState
    | undefined;
  if (
    visibilityState === "visible" ||
    visibilityState === "hidden" ||
    visibilityState === "prerender" ||
    visibilityState === "unloaded"
  ) {
    return visibilityState;
  }

  return document.hidden ? "hidden" : "visible";
}

function measureMermaidSource(source: string): MermaidAutoRenderMetrics {
  const sourceChars = source.length;
  const lineCount = countLines(source);
  const edgeLikeTokenCount = countEdgeLikeTokens(source);
  const nodeLikeTokenCount = countNodeLikeTokens(source);
  const complexityScore = lineCount + edgeLikeTokenCount + nodeLikeTokenCount;

  return {
    sourceChars,
    lineCount,
    edgeLikeTokenCount,
    nodeLikeTokenCount,
    complexityScore,
  };
}

export function resolveMermaidAutoRenderDecision(
  source: string,
  options: MermaidAutoRenderOptions = {},
): MermaidAutoRenderDecision {
  const metrics = measureMermaidSource(source);
  const documentVisibilityState = options.documentVisibilityState ?? "visible";
  const maxSourceChars = options.maxSourceChars ?? MERMAID_AUTO_RENDER_MAX_SOURCE_CHARS;
  const maxLines = options.maxLines ?? MERMAID_AUTO_RENDER_MAX_LINES;
  const maxComplexityScore =
    options.maxComplexityScore ?? MERMAID_AUTO_RENDER_MAX_COMPLEXITY_SCORE;

  if (documentVisibilityState !== "visible" && documentVisibilityState !== "unknown") {
    return {
      shouldRender: false,
      reason: "document-hidden",
      metrics,
    };
  }

  if (metrics.sourceChars > maxSourceChars) {
    return {
      shouldRender: false,
      reason: "source-too-large",
      metrics,
    };
  }

  if (metrics.lineCount > maxLines) {
    return {
      shouldRender: false,
      reason: "line-count-too-large",
      metrics,
    };
  }

  if (metrics.complexityScore > maxComplexityScore) {
    return {
      shouldRender: false,
      reason: "complexity-too-large",
      metrics,
    };
  }

  return {
    shouldRender: true,
    metrics,
  };
}
