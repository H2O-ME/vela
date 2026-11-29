/**
 * Levenshtein 编辑距离（插入 / 删除 / 替换各计 1）。
 *
 * 照 ZCode `apps/zcode-cli/packages/core/src/tool/levenshtein.ts:1-22` 的
 * 二维滚动数组实现。抽成独立文件而不是塞在 skill 工具里：未知工具名、
 * 未知技能名、未知命令名三处都要用同一份实现，复制会出现"某处阈值是 2、
 * 某处是 3"的漂移。
 */
export function levenshteinDistance(left: string, right: string): number {
  if (left === right) return 0;
  if (left.length === 0) return right.length;
  if (right.length === 0) return left.length;

  let previous = new Array<number>(right.length + 1);
  let current = new Array<number>(right.length + 1);
  for (let column = 0; column <= right.length; column += 1)
    previous[column] = column;

  for (let row = 1; row <= left.length; row += 1) {
    current[0] = row;
    for (let column = 1; column <= right.length; column += 1) {
      const substitutionCost = left[row - 1] === right[column - 1] ? 0 : 1;
      const deletion = (previous[column] ?? 0) + 1;
      const insertion = (current[column - 1] ?? 0) + 1;
      const substitution = (previous[column - 1] ?? 0) + substitutionCost;
      current[column] = Math.min(deletion, insertion, substitution);
    }
    const swap = previous;
    previous = current;
    current = swap;
  }
  return previous[right.length] ?? 0;
}
