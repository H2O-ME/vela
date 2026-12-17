import type { ConversationRow } from "@vela/shared";
import { groupIntoTurns, type TurnGroup } from "./turnGroups.js";

const views = new WeakMap<readonly ConversationRow[], ConversationTimelineLiveTailSplit>();

export function getTimelineView(rows: readonly ConversationRow[]): ConversationTimelineLiveTailSplit {
  const existing = views.get(rows);
  if (existing) return existing;
  const turns = groupIntoTurns(rows);
  const view = splitConversationTimelineLiveTail(getConversationRowsPartition(turns), turns);
  views.set(rows, view);
  return view;
}

/** 只有同一尾轮的单行增量能沿用历史。快照、前插、重排、新轮均在下次读取时重建。 */
export function advanceConversationRowsPartition(previous: ConversationRow[], next: ConversationRow[], index: number) {
  const view = views.get(previous);
  const live = view?.liveUnit;
  const replacement = next[index];
  if (!view || !live || !replacement || next.length !== previous.length) return;
  const offset = index - (previous.length - live.rows.length);
  if (offset < 0 || live.rows[offset] !== previous[index] || live.key !== `turn:${replacement.turnId}`) return;
  const rows = live.rows.slice();
  rows[offset] = replacement;
  views.set(next, { ...view, liveUnit: { ...live, rows } });
}

/**
 * rows.window 的「冻结历史 + 尾轮」分区（纯函数层，照 ZCode
 * `conversationProjectionStore.ts` 的 `getConversationRowsPartition`）。
 *
 * 为什么需要它：流式帧只改最后一轮，但 rows 每帧都是新数组，消费方只能
 * 逐行比较才知道历史没变，每帧成本随历史长度线性增长。分区让历史段在
 * 只改尾轮的帧之间保持同一个数组引用，虚拟化与高度缓存按引用复用。
 *
 * 这里按 TurnGroup[] 分区（Vela 的渲染单元就是轮）：最后一轮是 tail，
 * 其余是 history。尾轮起点 = 最后一轮首行；若同 turnId 在更早位置也
 * 出现过（冷快照截断合成组），起点前移到那里，保证两段轮次不相交。
 */

export interface ConversationRowsPartition {
  history: TurnGroup[];
  tail: TurnGroup[];
}

const EMPTY_PARTITION: ConversationRowsPartition = { history: [], tail: [] };
const partitions = new WeakMap<readonly TurnGroup[], ConversationRowsPartition>();

/** 按 TurnGroup 数组身份取分区；同一数组引用直接命中。 */
export function getConversationRowsPartition(
  turns: readonly TurnGroup[],
): ConversationRowsPartition {
  let partition = partitions.get(turns);
  if (!partition) {
    partition = splitTurnGroups(turns);
    partitions.set(turns, partition);
  }
  return partition;
}

function splitTurnGroups(turns: readonly TurnGroup[]): ConversationRowsPartition {
  const last = turns.at(-1);
  if (!last) return EMPTY_PARTITION;
  // 最后一轮为 tail；同 key 更早出现时整段前移（与 ZCode 按 turnId 收敛同规则）。
  let start = turns.findIndex((turn) => turn.key === last.key);
  if (start < 0) start = turns.length - 1;
  // 向前扩展：tail 内任一轮在更早位置出现过时并入，直到两段不相交。
  let expanded = true;
  while (expanded) {
    expanded = false;
    const tailKeys = new Set(turns.slice(start).map((turn) => turn.key));
    for (let index = start - 1; index >= 0; index -= 1) {
      if (tailKeys.has(turns[index]!.key)) {
        start = index;
        expanded = true;
        break;
      }
    }
  }
  return { history: turns.slice(0, start), tail: turns.slice(start) };
}

/**
 * live tail 分离（照 ZCode `splitConversationTimelineLiveTail`）：
 * 最后一轮常驻 normal-flow（不进虚拟列表），避免流式长高时
 * ResizeObserver 滞后一帧导致的底部跳动；其余轮次归虚拟列表。
 */
export interface ConversationTimelineLiveTailSplit {
  virtualizedUnits: TurnGroup[];
  liveUnit: TurnGroup | null;
  liveUnitIndex: number | null;
}

export function splitConversationTimelineLiveTail(
  partition: ConversationRowsPartition,
  allTurns: readonly TurnGroup[],
): ConversationTimelineLiveTailSplit {
  const { history, tail } = partition;
  const liveUnit = tail.at(-1) ?? history.at(-1) ?? null;
  if (!liveUnit) {
    return {
      virtualizedUnits: [...allTurns],
      liveUnit: null,
      liveUnitIndex: null,
    };
  }
  return {
    virtualizedUnits:
      tail.length === 0
        ? history.slice(0, -1)
        : tail.length === 1
          ? history
          : [...history, ...tail.slice(0, -1)],
    liveUnit,
    liveUnitIndex: history.length + tail.length - 1,
  };
}
