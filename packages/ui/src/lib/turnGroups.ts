import type { ConversationRow, TurnHeaderRow } from "@vela/shared";

/**
 * 按轮分组，并复用引用未变化的轮次对象（照 ZCode
 * `conversationTurnRenderUnits` 的 history/tail 分区 + 按引用缓存）。
 *
 * 流式帧只有尾轮在变：逐行比对后，未变化的轮次直接复用上一帧的
 * `TurnGroup` 对象，上层 memo 边界据此整轮 bail out，
 * 每帧派生成本与历史长度解耦。上一帧结果经模块级 WeakMap 按
 * rows 数组身份缓存——同一数组引用直接命中，换数组才增量比对。
 */

export interface TurnGroup {
  key: string;
  header?: TurnHeaderRow;
  rows: ConversationRow[];
}

const turnsCache = new WeakMap<readonly ConversationRow[], TurnGroup[]>();

function sameTurnRows(a: TurnGroup, b: TurnGroup): boolean {
  if (a.header !== b.header) return false;
  if (a.rows.length !== b.rows.length) return false;
  for (let index = 0; index < a.rows.length; index += 1) {
    if (a.rows[index] !== b.rows[index]) return false;
  }
  return true;
}

export function groupIntoTurns(rows: ConversationRow[]): TurnGroup[] {
  const cached = turnsCache.get(rows);
  if (cached) return cached;

  const turns: TurnGroup[] = [];
  let current: TurnGroup | null = null;

  for (const row of rows) {
    if (row.kind === "turnHeader") {
      // key 只依赖协议稳定的 turnId。旧实现把 header.rowId 拼进 key，
      // 冷快照先按 turnId 合成组、补页拿到 turnHeader 后 key 变化，
      // 整个 TurnSection 会重挂（折叠状态/动画/滚动锚点全部丢失）。
      // ZCode `conversationTurnRenderUnits.ts` 对 render unit key 有同一约束。
      current = { key: `turn:${row.turnId}`, header: row, rows: [] };
      turns.push(current);
      continue;
    }
    // 冷快照可能截掉 turnHeader：按 turnId 合成组，保证行不会丢失。
    if (!current || current.header?.turnId !== row.turnId) {
      current = { key: `turn:${row.turnId}`, rows: [] };
      turns.push(current);
    }
    current.rows.push(row);
  }

  // 与上一帧逐轮比对：内容逐行引用未变的轮次复用旧对象。
  // WeakMap 按数组身份缓存，新数组到来时以最近一次结果为基线。
  const previous = lastTurns;
  if (previous && previous.length === turns.length) {
    let reused = true;
    for (let index = 0; index < turns.length; index += 1) {
      const oldTurn = previous[index]!;
      const newTurn = turns[index]!;
      if (oldTurn.key === newTurn.key && sameTurnRows(oldTurn, newTurn)) {
        turns[index] = oldTurn;
      } else {
        reused = false;
      }
    }
    if (reused) turnsCache.set(rows, turns);
  }
  lastTurns = turns;
  turnsCache.set(rows, turns);
  return turns;
}

let lastTurns: TurnGroup[] | null = null;
