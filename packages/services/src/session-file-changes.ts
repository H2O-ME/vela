import type { TurnFileChangeSummary, TurnFileCheckpoint } from "@vela/shared";

/**
 * 一轮内的文件变更累计器（ZCode `recordTurnFileChange` + `buildTurnFileChangeSummary`）。
 *
 * 同一文件在一轮里可能被多次写入：checkpoint 必须保留**第一次写入前**的内容，
 * 否则撤销只能退回到中间状态。行数统计按"首次 before → 最后一次 after"计算，
 * 与轮尾用户看到的净变化一致。
 */

function countLines(text: string | null): number {
  if (text === null || text.length === 0) return 0;
  const lines = text.split(/\r?\n/);
  // 文件末尾的换行不算多一行；否则所有以 \n 结尾的文件都会多 1。
  if (lines.at(-1) === "") lines.pop();
  return lines.length;
}

/**
 * 行级增删统计。
 *
 * 用行多重集合差而不是 LCS：重排/大文件下 LCS 是 O(n*m)，几千行的文件就能
 * 卡住 Host；而卡片展示的是增删行数，不是可应用的补丁，多重集合差在这里
 * 与结构化 diff 的计数一致（修改一行 = 1 增 1 删，插入/删除按剩余行计）。
 */
export function countLineChanges(
  before: string | null,
  after: string | null,
): { additions: number; deletions: number } {
  if (before === null) return { additions: countLines(after), deletions: 0 };
  if (after === null) return { additions: 0, deletions: countLines(before) };

  const remaining = new Map<string, number>();
  for (const line of before.split(/\r?\n/)) {
    remaining.set(line, (remaining.get(line) ?? 0) + 1);
  }
  let additions = 0;
  for (const line of after.split(/\r?\n/)) {
    const count = remaining.get(line) ?? 0;
    if (count > 0) remaining.set(line, count - 1);
    else additions += 1;
  }
  let deletions = 0;
  for (const count of remaining.values()) deletions += count;
  return { additions, deletions };
}

export class TurnFileChangeTracker {
  private readonly entries = new Map<string, TurnFileCheckpoint>();
  private nextSequence = 0;

  record(change: {
    relativePath: string;
    before: string | null;
    after: string | null;
  }): void {
    const existing = this.entries.get(change.relativePath);
    const before = existing ? existing.beforeContent : change.before;
    const stats = countLineChanges(before, change.after);
    this.entries.set(change.relativePath, {
      relativePath: change.relativePath,
      beforeContent: before,
      afterContent: change.after,
      additions: stats.additions,
      deletions: stats.deletions,
      sequence: existing ? existing.sequence : this.nextSequence++,
    });
  }

  get size(): number {
    return this.entries.size;
  }

  list(): TurnFileCheckpoint[] {
    return [...this.entries.values()].sort(
      (left, right) => left.sequence - right.sequence,
    );
  }

  summary(): TurnFileChangeSummary | undefined {
    if (this.entries.size === 0) return undefined;
    let additions = 0;
    let deletions = 0;
    for (const entry of this.entries.values()) {
      additions += entry.additions;
      deletions += entry.deletions;
    }
    return { additions, deletions, files: this.entries.size, state: "active" };
  }
}
