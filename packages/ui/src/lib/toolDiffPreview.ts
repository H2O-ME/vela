export { buildUnifiedDiff, countDiffLineStat } from "@vela/shared";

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
