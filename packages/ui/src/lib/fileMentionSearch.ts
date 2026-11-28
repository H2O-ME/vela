import {
  filterPromptInputSuggestions,
  type PromptInputSuggestionItem,
} from "./promptInputTriggers.js";

/**
 * @ 文件引用候选（照 ZCode `mentions/providers/fileMentionProvider` 的
 * 「空 query 给预览、有 query 做模糊过滤」语义，按 Vela 能力裁剪）。
 *
 * 候选值就是 workspace 相对路径（服务端 `listWorkspaceFiles` 已排序）；
 * label 用文件名，description 用所在目录——面板一行能同时看到"是什么"与"在哪"。
 */

/** `@` 面板打开、尚未输入 query 时展示的预览条数（ZCode 同值）。 */
export const FILE_MENTION_PREVIEW_LIMIT = 10;

/**
 * 渲染层的硬上限：ZCode 用虚拟列表容纳上千条；Vela 面板是非虚拟列表，
 * 超过这个数量的过滤结果对用户也没有意义，直接截断。
 */
export const FILE_MENTION_DISPLAY_CAP = 100;

export function buildFileMentionSuggestions(files: readonly string[]): PromptInputSuggestionItem[] {
  return files.map((relativePath) => {
    const slashIndex = relativePath.lastIndexOf("/");
    return {
      id: `file:${relativePath}`,
      trigger: "@",
      value: relativePath,
      label: slashIndex >= 0 ? relativePath.slice(slashIndex + 1) : relativePath,
      description: slashIndex >= 0 ? relativePath.slice(0, slashIndex) : "",
      keywords: relativePath.split("/"),
    };
  });
}

export function filterFileMentionSuggestions(
  suggestions: readonly PromptInputSuggestionItem[],
  query: string,
): PromptInputSuggestionItem[] {
  const normalizedQuery = query.trim();
  if (!normalizedQuery) {
    return suggestions.slice(0, FILE_MENTION_PREVIEW_LIMIT);
  }

  return filterPromptInputSuggestions([...suggestions], normalizedQuery).slice(
    0,
    FILE_MENTION_DISPLAY_CAP,
  );
}
