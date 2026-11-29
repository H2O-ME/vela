/**
 * 工具入参的 unified diff 构造（照 ZCode `lib/toolDiffPreview.ts` 移植）。
 *
 * 用于权限审批卡与工具行的 Edit 预览：ZCode 用 `@pierre/diffs` 渲染高亮 diff，
 * Vela 没有该依赖，只保留**文本事实**——`buildUnifiedDiff` 逐行照搬 + 行数统计，
 * 渲染层按行首字符着色（`+` 绿 / `-` 红 / 空格中性），语义与 ZCode 一致。
 *
 * 为什么不直接展示 old_string / new_string 两段：用户审批时需要看到"改在哪"，
 * 两段独立文本无法表达相对位置；ZCode 同一处也是渲染 unified diff。
 *
 * 大区间处理照 ZCode：超过 `MAX_DIFF_LCS_CELLS` 单元格时先用唯一行锚点拆分，
 * 拆不动再退化成"整段删除 + 整段新增"，避免主线程被 O(n·m) 卡住。
 */

const MAX_DIFF_LCS_CELLS = 60_000;

interface LineMatch {
  beforeIndex: number;
  afterIndex: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function findStringField(
  value: unknown,
  keys: readonly string[],
): string | undefined {
  if (!isRecord(value)) return undefined;
  for (const key of keys) {
    const candidate = value[key];
    if (typeof candidate === "string" && candidate.trim()) return candidate;
  }
  return undefined;
}

/** 从工具入参里取 before/after（ZCode `extractBeforeAfter` 同键集合）。 */
export function extractBeforeAfter(
  value: unknown,
): { before: string; after: string } | null {
  if (!isRecord(value)) return null;
  const before = findStringField(value, [
    "before",
    "old_string",
    "oldText",
    "oldContent",
  ]);
  const after = findStringField(value, [
    "after",
    "new_string",
    "newText",
    "newContent",
  ]);
  if (before !== undefined && after !== undefined) return { before, after };
  return null;
}

function splitLines(text: string): string[] {
  return text.length === 0 ? [] : text.split("\n");
}

function formatDiffRangeFromSliceStart(
  startIndex: number,
  lineCount: number,
): string {
  if (lineCount === 0) return `${startIndex},0`;
  return `${startIndex + 1},${lineCount}`;
}

function countSharedPrefix(
  beforeLines: readonly string[],
  afterLines: readonly string[],
): number {
  const maxLength = Math.min(beforeLines.length, afterLines.length);
  let index = 0;
  while (index < maxLength && beforeLines[index] === afterLines[index]) {
    index += 1;
  }
  return index;
}

function countSharedSuffix(
  beforeLines: readonly string[],
  afterLines: readonly string[],
  sharedPrefixCount: number,
): number {
  const maxLength =
    Math.min(beforeLines.length, afterLines.length) - sharedPrefixCount;
  let offset = 0;
  while (
    offset < maxLength &&
    beforeLines[beforeLines.length - 1 - offset] ===
      afterLines[afterLines.length - 1 - offset]
  ) {
    offset += 1;
  }
  return offset;
}

function appendLinesWithPrefix(
  patchLines: string[],
  prefix: " " | "+" | "-",
  lines: readonly string[],
): void {
  patchLines.push(...lines.map((line) => `${prefix}${line}`));
}

function collectUniqueLineMatches(
  beforeLines: readonly string[],
  afterLines: readonly string[],
): LineMatch[] {
  const beforeOccurrences = new Map<
    string,
    { count: number; firstIndex: number }
  >();
  const afterOccurrences = new Map<
    string,
    { count: number; firstIndex: number }
  >();

  for (let index = 0; index < beforeLines.length; index += 1) {
    const line = beforeLines[index]!;
    const existing = beforeOccurrences.get(line);
    if (existing) existing.count += 1;
    else beforeOccurrences.set(line, { count: 1, firstIndex: index });
  }
  for (let index = 0; index < afterLines.length; index += 1) {
    const line = afterLines[index]!;
    const existing = afterOccurrences.get(line);
    if (existing) existing.count += 1;
    else afterOccurrences.set(line, { count: 1, firstIndex: index });
  }

  const matches: LineMatch[] = [];
  for (const [line, beforeOccurrence] of beforeOccurrences) {
    const afterOccurrence = afterOccurrences.get(line);
    if (beforeOccurrence.count !== 1 || afterOccurrence?.count !== 1) continue;
    matches.push({
      beforeIndex: beforeOccurrence.firstIndex,
      afterIndex: afterOccurrence.firstIndex,
    });
  }
  matches.sort((left, right) => left.beforeIndex - right.beforeIndex);
  return matches;
}

function findIncreasingAnchorMatches(
  matches: readonly LineMatch[],
): LineMatch[] {
  if (matches.length === 0) return [];

  const predecessors = Array<number>(matches.length).fill(-1);
  const pileTops: number[] = [];

  for (let index = 0; index < matches.length; index += 1) {
    const match = matches[index]!;
    let low = 0;
    let high = pileTops.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      const currentTop = pileTops[middle]!;
      if (matches[currentTop]!.afterIndex < match.afterIndex) low = middle + 1;
      else high = middle;
    }
    if (low > 0) predecessors[index] = pileTops[low - 1]!;
    pileTops[low] = index;
  }

  const anchors: LineMatch[] = [];
  let currentIndex = pileTops[pileTops.length - 1]!;
  while (currentIndex >= 0) {
    anchors.push(matches[currentIndex]!);
    currentIndex = predecessors[currentIndex] ?? -1;
  }
  return anchors.reverse();
}

function appendDiffBody(
  patchLines: string[],
  beforeLines: readonly string[],
  afterLines: readonly string[],
): void {
  if (beforeLines.length === 0) {
    appendLinesWithPrefix(patchLines, "+", afterLines);
    return;
  }
  if (afterLines.length === 0) {
    appendLinesWithPrefix(patchLines, "-", beforeLines);
    return;
  }

  if (beforeLines.length * afterLines.length > MAX_DIFF_LCS_CELLS) {
    // 大区间先按唯一行锚点拆分，拆不动再退化成整段删/加（ZCode 同策略）。
    const anchors = findIncreasingAnchorMatches(
      collectUniqueLineMatches(beforeLines, afterLines),
    );
    if (anchors.length === 0) {
      appendLinesWithPrefix(patchLines, "-", beforeLines);
      appendLinesWithPrefix(patchLines, "+", afterLines);
      return;
    }
    let previousBeforeIndex = 0;
    let previousAfterIndex = 0;
    for (const anchor of anchors) {
      appendDiffBody(
        patchLines,
        beforeLines.slice(previousBeforeIndex, anchor.beforeIndex),
        afterLines.slice(previousAfterIndex, anchor.afterIndex),
      );
      patchLines.push(` ${beforeLines[anchor.beforeIndex]!}`);
      previousBeforeIndex = anchor.beforeIndex + 1;
      previousAfterIndex = anchor.afterIndex + 1;
    }
    appendDiffBody(
      patchLines,
      beforeLines.slice(previousBeforeIndex),
      afterLines.slice(previousAfterIndex),
    );
    return;
  }

  const lcs = Array.from({ length: beforeLines.length + 1 }, () =>
    Array<number>(afterLines.length + 1).fill(0),
  );
  for (
    let beforeIndex = beforeLines.length - 1;
    beforeIndex >= 0;
    beforeIndex -= 1
  ) {
    for (
      let afterIndex = afterLines.length - 1;
      afterIndex >= 0;
      afterIndex -= 1
    ) {
      lcs[beforeIndex]![afterIndex] =
        beforeLines[beforeIndex] === afterLines[afterIndex]
          ? (lcs[beforeIndex + 1]![afterIndex + 1] ?? 0) + 1
          : Math.max(
              lcs[beforeIndex + 1]![afterIndex] ?? 0,
              lcs[beforeIndex]![afterIndex + 1] ?? 0,
            );
    }
  }

  let beforeIndex = 0;
  let afterIndex = 0;
  while (beforeIndex < beforeLines.length || afterIndex < afterLines.length) {
    const beforeLine = beforeLines[beforeIndex];
    const afterLine = afterLines[afterIndex];

    if (
      beforeLine !== undefined &&
      afterLine !== undefined &&
      beforeLine === afterLine
    ) {
      patchLines.push(` ${beforeLine}`);
      beforeIndex += 1;
      afterIndex += 1;
      continue;
    }
    if (beforeLine === undefined && afterLine !== undefined) {
      patchLines.push(`+${afterLine}`);
      afterIndex += 1;
      continue;
    }
    if (afterLine === undefined && beforeLine !== undefined) {
      patchLines.push(`-${beforeLine}`);
      beforeIndex += 1;
      continue;
    }

    const skipAfterScore = lcs[beforeIndex]![afterIndex + 1] ?? -1;
    const skipBeforeScore = lcs[beforeIndex + 1]![afterIndex] ?? -1;
    if (afterLine !== undefined && skipAfterScore >= skipBeforeScore) {
      patchLines.push(`+${afterLine}`);
      afterIndex += 1;
      continue;
    }
    if (beforeLine !== undefined) {
      patchLines.push(`-${beforeLine}`);
      beforeIndex += 1;
    }
  }
}

/**
 * 构造 unified diff。`contextLines` 给出时只保留变更附近的行窗口
 * （ZCode 同参数：消息摘要与审批卡只服务"定位改在哪"，不回放整份文件）。
 */
export function buildUnifiedDiff(
  before: string,
  after: string,
  fileLabel: string,
  options?: { contextLines?: number },
): string {
  const contextLines = options?.contextLines;
  const hasContextLimit =
    typeof contextLines === "number" &&
    Number.isFinite(contextLines) &&
    contextLines >= 0;
  const normalizedContextLines = hasContextLimit
    ? Math.max(0, Math.floor(contextLines))
    : 0;

  const beforeLines = splitLines(before);
  const afterLines = splitLines(after);
  const sharedPrefixCount = countSharedPrefix(beforeLines, afterLines);
  const sharedSuffixCount = countSharedSuffix(
    beforeLines,
    afterLines,
    sharedPrefixCount,
  );
  const beforeMiddle = beforeLines.slice(
    sharedPrefixCount,
    beforeLines.length - sharedSuffixCount,
  );
  const afterMiddle = afterLines.slice(
    sharedPrefixCount,
    afterLines.length - sharedSuffixCount,
  );
  const isCreatedFile = beforeLines.length === 0 && afterLines.length > 0;
  const isDeletedFile = beforeLines.length > 0 && afterLines.length === 0;

  const limitedPrefixCount = hasContextLimit
    ? Math.min(sharedPrefixCount, normalizedContextLines)
    : sharedPrefixCount;
  const limitedSuffixCount = hasContextLimit
    ? Math.min(sharedSuffixCount, normalizedContextLines)
    : sharedSuffixCount;

  const beforeSliceStart = sharedPrefixCount - limitedPrefixCount;
  const beforeRangeLineCount =
    limitedPrefixCount + beforeMiddle.length + limitedSuffixCount;
  const afterRangeLineCount =
    limitedPrefixCount + afterMiddle.length + limitedSuffixCount;

  const patchLines = [
    `diff --git a/${fileLabel} b/${fileLabel}`,
    isCreatedFile ? "--- /dev/null" : `--- a/${fileLabel}`,
    isDeletedFile ? "+++ /dev/null" : `+++ b/${fileLabel}`,
    `@@ -${formatDiffRangeFromSliceStart(beforeSliceStart, beforeRangeLineCount)} +${formatDiffRangeFromSliceStart(beforeSliceStart, afterRangeLineCount)} @@`,
  ];

  appendLinesWithPrefix(
    patchLines,
    " ",
    beforeLines.slice(
      sharedPrefixCount - limitedPrefixCount,
      sharedPrefixCount,
    ),
  );
  appendDiffBody(patchLines, beforeMiddle, afterMiddle);
  if (limitedSuffixCount > 0) {
    appendLinesWithPrefix(
      patchLines,
      " ",
      beforeLines.slice(
        beforeLines.length - sharedSuffixCount,
        beforeLines.length - sharedSuffixCount + limitedSuffixCount,
      ),
    );
  }

  return patchLines.join("\n");
}

export interface DiffLineStat {
  added: number;
  removed: number;
}

/** 统计 diff 正文的增删行数（`@@` 与文件头不计）。 */
export function countDiffLineStat(patch: string): DiffLineStat {
  let added = 0;
  let removed = 0;
  for (const line of patch.split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) added += 1;
    else if (line.startsWith("-")) removed += 1;
  }
  return { added, removed };
}
