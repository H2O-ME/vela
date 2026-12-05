import { buildUnifiedDiff, countDiffLineStat, type TurnFileCheckpoint } from "@vela/shared";

export function countLineChanges(before: string | null, after: string | null) {
  const stats = countDiffLineStat(buildUnifiedDiff(before ?? "", after ?? "", "file", { contextLines: 0 }));
  return { additions: stats.added, deletions: stats.removed };
}

export interface FileWriteChange {
  relativePath: string;
  before: string | null;
  after: string | null;
}

export function nextCheckpoint(
  change: FileWriteChange,
  previous: TurnFileCheckpoint | undefined,
  sequence: number,
): TurnFileCheckpoint | null {
  // A user edit between two tool writes becomes the new rewind baseline.
  const before = previous && previous.afterContent === change.before ? previous.beforeContent : change.before;
  if (before === change.after) return null;
  return {
    relativePath: change.relativePath,
    beforeContent: before,
    afterContent: change.after,
    sequence: previous?.sequence ?? sequence,
    ...countLineChanges(before, change.after),
  };
}
