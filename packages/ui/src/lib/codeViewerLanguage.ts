/**
 * 只读预览的语言推断（照 ZCode `lib/codeViewer.ts` 的 `inferCodeLanguage`）。
 *
 * 推断顺序与 ZCode 一致：扩展名表 → shebang（python / bash）→ diff 形状
 * → 兜底 `log`。扩展名表是 ZCode `EXTENSION_TO_LANGUAGE` 的原样移植
 * （34 项）；Vela 的渲染器是 Streamdown 的 shiki，ZCode 是 @pierre/diffs，
 * 两者都能消费同一组 BundledLanguage 名。
 */

const EXTENSION_TO_PREVIEW_LANGUAGE: Record<string, string> = {
  bash: "bash",
  c: "c",
  cc: "cpp",
  css: "css",
  diff: "diff",
  go: "go",
  h: "c",
  htm: "html",
  html: "html",
  java: "java",
  js: "javascript",
  json: "json",
  jsx: "jsx",
  md: "markdown",
  mermaid: "mermaid",
  mmd: "mermaid",
  mjs: "javascript",
  py: "python",
  rb: "ruby",
  rs: "rust",
  sh: "bash",
  sql: "sql",
  svg: "xml",
  text: "log",
  toml: "toml",
  ts: "typescript",
  tsx: "tsx",
  txt: "log",
  xml: "xml",
  yaml: "yaml",
  yml: "yaml",
};

/** diff 形状探测（照 ZCode `looksLikeDiff`）。 */
export function looksLikeDiff(text: string): boolean {
  return /^(diff --git|--- |\+\+\+ |@@ )/m.test(text);
}

/** 按扩展名 / shebang / 内容形状推断预览语言；兜底 `log`。 */
export function inferPreviewLanguage(
  path: string,
  contentHint?: string,
): string {
  const leaf = path.split(/[\\/]/).pop() ?? "";
  const extension = leaf.includes(".")
    ? leaf.split(".").pop()?.toLowerCase()
    : undefined;
  if (extension && EXTENSION_TO_PREVIEW_LANGUAGE[extension]) {
    return EXTENSION_TO_PREVIEW_LANGUAGE[extension];
  }
  if (contentHint?.startsWith("#!/")) {
    if (contentHint.includes("python")) return "python";
    if (contentHint.includes("bash") || contentHint.includes("sh")) {
      return "bash";
    }
  }
  if (contentHint && looksLikeDiff(contentHint)) return "diff";
  return "log";
}

/**
 * 高亮上限：Streamdown 的 shiki 高亮在主线程同步分词，且没有虚拟滚动；
 * 超过该字符数的文本退回纯 `<pre>`。ZCode 用 @pierre/diffs 的虚拟化
 * 没有这一层，属于 Vela 渲染器差异下的保守护栏。
 */
export const CODE_HIGHLIGHT_MAX_CHARS = 64 * 1024;

/** mermaid 语言判定（照 ZCode `isMermaidLanguage` 的窄集）。 */
export function isMermaidLanguage(language: string): boolean {
  return language === "mermaid";
}
