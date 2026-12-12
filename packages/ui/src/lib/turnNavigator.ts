import type { ConversationRow } from "@vela/shared";

/**
 * 轮导航目录（照 ZCode `v4/conversationTurnNavigatorHelpers.ts`）。
 *
 * 导航粒度是「用户 query」而不是 turn：一个 turn 里可能有排队的多条输入，
 * 目录必须逐条可跳，不能把整轮合并成一项。turn 只用来取助手预览与运行态。
 *
 * 与 ZCode 的差异只有数据源：Vela 没有 provider 侧的 background/goal/mailbox
 * 行，`userInput` 行全部是用户主动发送的 query，因此不需要 `origin === "realUser"`
 * 过滤。
 */

export interface TurnNavigatorItem {
  key: string;
  turnId: string;
  /** 所在轮在 renderUnits 中的下标（虚拟几何判 active 用）。 */
  unitIndex: number;
  rowId: number;
  userPreview: string;
  assistantPreview: string;
  assistantPreviewKind: "text" | "running" | "empty";
  isRunning: boolean;
}

export interface TurnNavigatorVirtualItem {
  index: number;
  start: number;
  size: number;
}

export interface TurnNavigatorLabels {
  emptyAssistant: string;
  runningAssistant: string;
  userFallback: string;
}

interface TurnBucket {
  turnId: string;
  running: boolean;
  queries: { rowId: number; text: string }[];
  assistantTexts: string[];
}

const MAX_PREVIEW_CHARS = 220;
const MAX_PREVIEW_PARAGRAPHS = 2;

function truncatePreview(text: string, maxChars: number): string {
  const limit = Math.max(8, maxChars);
  if (text.length <= limit) return text;
  return `${text.slice(0, limit - 3).trimEnd()}...`;
}

/**
 * 折叠空白、最多保留两段并截断（逐字符扫描照 ZCode `buildPreviewText`）。
 * 逐字符扫描而不是整段正则，是因为流式正文可能很长，每次目录重建都整段
 * 匹配会产生平方级开销。
 */
export function buildPreviewText(
  texts: readonly string[],
  fallback: string,
  maxChars = MAX_PREVIEW_CHARS,
  maxParagraphs = MAX_PREVIEW_PARAGRAPHS,
): string {
  const charLimit = Math.max(8, maxChars);
  const paragraphLimit = Math.trunc(Math.max(1, maxParagraphs));
  let preview = "";
  let paragraphs = 1;
  let whitespace = false;
  let newlines = 0;

  for (const text of texts) {
    if (preview) {
      whitespace = true;
      newlines = 2;
    }
    for (let index = 0; index < text.length; index += 1) {
      const character = text[index]!;
      if (/\s/u.test(character)) {
        whitespace = true;
        if (character === "\n") newlines += 1;
        continue;
      }
      if (whitespace && preview) {
        if (newlines >= 2) {
          if (paragraphs >= paragraphLimit)
            return truncatePreview(preview, charLimit);
          paragraphs += 1;
          preview += "\n";
        } else {
          preview += " ";
        }
      }
      preview += character;
      whitespace = false;
      newlines = 0;
      if (preview.length > charLimit)
        return truncatePreview(preview, charLimit);
    }
  }

  return preview || fallback;
}

/**
 * 按行序构建目录。冷快照可能截掉 turnHeader，此时按 row.turnId 合成一轮，
 * 行不会因为缺少 header 而从目录里消失（与时间线 groupIntoTurns 同规则）。
 */
export function buildTurnNavigatorItems(
  rows: readonly ConversationRow[],
  labels: TurnNavigatorLabels,
): TurnNavigatorItem[] {
  const buckets: TurnBucket[] = [];
  let current: TurnBucket | null = null;

  for (const row of rows) {
    if (row.kind === "turnHeader") {
      current = {
        turnId: row.turnId,
        running: row.state === "running",
        queries: [],
        assistantTexts: [],
      };
      buckets.push(current);
      continue;
    }
    if (!current || current.turnId !== row.turnId) {
      current = {
        turnId: row.turnId,
        running: false,
        queries: [],
        assistantTexts: [],
      };
      buckets.push(current);
    }
    if (row.kind === "userInput") {
      current.queries.push({ rowId: row.rowId, text: row.text });
    } else if (row.kind === "assistantText") {
      current.assistantTexts.push(row.text);
    }
  }

  return buckets.flatMap((bucket, unitIndex) => {
    if (bucket.queries.length === 0) return [];
    const hasAssistantText = bucket.assistantTexts.length > 0;
    const assistantPreview = hasAssistantText
      ? buildPreviewText(bucket.assistantTexts, labels.emptyAssistant)
      : bucket.running
        ? labels.runningAssistant
        : labels.emptyAssistant;
    const assistantPreviewKind = hasAssistantText
      ? ("text" as const)
      : bucket.running
        ? ("running" as const)
        : ("empty" as const);

    return bucket.queries.map((query, queryIndex) => ({
      key: `${bucket.turnId}:query:${query.rowId}`,
      turnId: bucket.turnId,
      unitIndex,
      rowId: query.rowId,
      userPreview: buildPreviewText([query.text], labels.userFallback),
      assistantPreview,
      assistantPreviewKind,
      // 同一运行轮里只有最后一条 query 仍代表当前工作。
      isRunning: bucket.running && queryIndex === bucket.queries.length - 1,
    }));
  });
}

export interface TurnNavigatorQueryPosition {
  rowId: number;
  start: number;
  end: number;
}

function nonNegative(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * 视口顶部最近的 query（照 ZCode `resolveConversationTurnNavigatorActiveQueryRowId`）：
 * 优先「与视口相交且离顶部最近」的项；没有相交项时取视口上方最近的一条，
 * 再退到下方最近的一条。平局按 start 小、rowId 小的顺序裁决。
 */
export function resolveActiveQueryRowId(
  positions: readonly TurnNavigatorQueryPosition[],
  scrollOffsetPx: number,
  viewportHeightPx: number,
): number | undefined {
  if (positions.length === 0) return undefined;

  const viewportStart = nonNegative(scrollOffsetPx);
  const viewportEnd =
    viewportStart + Math.max(1, nonNegative(viewportHeightPx));
  let nearest: TurnNavigatorQueryPosition | undefined;
  let nearestDistance = Number.POSITIVE_INFINITY;
  let before: TurnNavigatorQueryPosition | undefined;
  let after: TurnNavigatorQueryPosition | undefined;

  for (const position of positions) {
    const start = nonNegative(position.start);
    const end = Math.max(start, nonNegative(position.end));
    const delta = Math.abs(start - viewportStart);
    if (
      end >= viewportStart &&
      start <= viewportEnd &&
      (delta < nearestDistance ||
        (delta === nearestDistance &&
          nearest !== undefined &&
          (start < nearest.start ||
            (start === nearest.start && position.rowId < nearest.rowId))))
    ) {
      nearest = { ...position, start, end };
      nearestDistance = delta;
    }
    if (
      start <= viewportStart &&
      (before === undefined ||
        start > before.start ||
        (start === before.start && position.rowId > before.rowId))
    ) {
      before = { ...position, start, end };
    }
    if (
      start > viewportStart &&
      (after === undefined ||
        start < after.start ||
        (start === after.start && position.rowId < after.rowId))
    ) {
      after = { ...position, start, end };
    }
  }

  return (nearest ?? before ?? after)?.rowId;
}

/**
 * 虚拟几何下的 active 单元（照 ZCode
 * `resolveConversationTurnNavigatorActiveUnitIndex`）：视口内可见单元里
 * 距视口顶部最近者；无可见交集时退到顶部附近单元。
 * items 按 unitIndex 升序（同轮多 query 共享 unitIndex），二分定位首项。
 */
export function resolveActiveUnitIndex(input: {
  items: readonly TurnNavigatorItem[];
  virtualItems: readonly TurnNavigatorVirtualItem[];
  scrollOffsetPx: number;
  viewportHeightPx: number;
}): number | undefined {
  const { items, virtualItems } = input;
  if (items.length === 0) return undefined;

  const lowerBound = (unitIndex: number) => {
    let low = 0;
    let high = items.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (items[middle]!.unitIndex < unitIndex) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  const viewportStart = nonNegative(input.scrollOffsetPx);
  const viewportEnd =
    viewportStart + Math.max(1, nonNegative(input.viewportHeightPx));

  let activeUnitIndex: number | undefined;
  let activeDistance = Number.POSITIVE_INFINITY;
  for (const virtualItem of virtualItems) {
    const item = items[lowerBound(virtualItem.index)];
    if (item?.unitIndex !== virtualItem.index) continue;
    const rowStart = nonNegative(virtualItem.start);
    const rowEnd = rowStart + Math.max(1, nonNegative(virtualItem.size));
    if (rowEnd < viewportStart || rowStart > viewportEnd) continue;
    const distanceToViewportStart =
      rowStart <= viewportStart ? 0 : rowStart - viewportStart;
    if (distanceToViewportStart < activeDistance) {
      activeUnitIndex = item.unitIndex;
      activeDistance = distanceToViewportStart;
    }
  }

  if (activeUnitIndex !== undefined) return activeUnitIndex;

  const topVirtualIndex = virtualItems.find((item) => {
    const rowStart = nonNegative(item.start);
    const rowEnd = rowStart + Math.max(1, nonNegative(item.size));
    return rowEnd >= viewportStart && rowStart <= viewportEnd;
  })?.index;
  if (topVirtualIndex === undefined) return items[0]?.unitIndex;

  return (
    items[lowerBound(topVirtualIndex)]?.unitIndex ??
    items.at(-1)?.unitIndex ??
    items[0]?.unitIndex
  );
}
