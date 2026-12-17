import { emptySessionUsage } from "@vela/shared";
import { advanceConversationRowsPartition } from "../lib/conversationRowsPartition.js";
import type {
  BackgroundBashJob,
  ConversationRow,
  DeltaOp,
  GoalState,
  InputRouting,
  PendingInteraction,
  QueueState,
  SessionControl,
  SessionMetaState,
  SessionUsageState,
  SubagentProjectionState,
  TodoItem,
} from "@vela/shared";

/**
 * 会话内容投影（纯函数）。
 *
 * 从 store 中拆出：这些函数不持有任何状态，也不依赖服务访问器，
 * 单独放一个文件才能既保持 store 文件在行数上限内，又让纯函数测试直接导入。
 * 语义是 ZCode `zcode-protocol-v4/apply.ts` 的宿主化改写，不得引入额外分支：
 * - 未加载 rowId 的 upsert/delta 是 no-op（不"复活"被逐出的行）；
 * - `row.removed` 删除 fromRowId 及之后的全部行；
 * - `state.updated` 键级整体替换，绝不深合并。
 */
export interface ProjectionState {
  rows: ConversationRow[];
  totalCount: number;
  firstRowId: number | null;
  control: SessionControl;
  meta: SessionMetaState;
  usage: SessionUsageState;
  pendingInteractions: PendingInteraction[];
  inputRouting: InputRouting;
  queue: QueueState;
  /** 会话任务清单（TodoWrite 整体替换）。 */
  todos: TodoItem[];
  /** 子智能体运行态投影（整体替换，不做集合合并）。 */
  subagents: SubagentProjectionState;
  backgroundWorks: BackgroundBashJob[];
  /** 会话目标投影（`null` = 没有目标；整体替换）。 */
  goal: GoalState | null;
  /** 行日志代际（快照携带）；loadOlder 用它拒绝跨代拼接。 */
  logEpoch: string;
  revision: number;
}

export const EMPTY_CONTROL: SessionControl = {
  phase: "draft",
  sessionEnded: false,
  canStop: false,
  stopState: "idle",
  stopTargetKind: "unknown",
  lastError: null,
  runningStartedAt: null,
};

export const EMPTY_META: SessionMetaState = {
  title: "",
  titleSource: "default",
};

/** 空闲会话的路由与队列初值；快照到达后整体替换。 */
export const EMPTY_INPUT_ROUTING: InputRouting = { mode: "startNow" };
export const EMPTY_QUEUE: QueueState = { items: [], autoDrain: true };
/** 空子代理投影：无 child、无运行项、结束数为 0（revision 0）。 */
export const EMPTY_SUBAGENTS: SubagentProjectionState = {
  revision: 0,
  childSessionIds: [],
  running: [],
  endedTotal: 0,
};

/**
 * 清空当前会话投影，保留项目选择。
 *
 * 项目切换、项目移除、会话归档/删除、重选会话都必须同时复位 A/B 两区；
 * 集中一处避免漏清 `revision`/`seq` 导致下一帧被误判为断档。
 */
export function emptySessionProjection(): ProjectionState & { seq: number } {
  return {
    rows: [],
    totalCount: 0,
    firstRowId: null,
    control: EMPTY_CONTROL,
    meta: EMPTY_META,
    usage: emptySessionUsage(),
    pendingInteractions: [],
    inputRouting: EMPTY_INPUT_ROUTING,
    queue: EMPTY_QUEUE,
    todos: [],
    subagents: EMPTY_SUBAGENTS,
    backgroundWorks: [],
    goal: null,
    logEpoch: "",
    revision: 0,
    seq: 0,
  };
}

export function applyDelta(
  state: ProjectionState,
  delta: DeltaOp,
): ProjectionState {
  switch (delta.op) {
    case "row.appended": {
      // 去重：重连后可能收到重叠帧，重复 append 会让同一行出现两次。
      const last = state.rows.at(-1);
      if (last && last.rowId >= delta.row.rowId && state.rows.some((entry) => entry.rowId === delta.row.rowId)) return state;
      return {
        ...state,
        rows: [...state.rows, delta.row],
        totalCount: state.totalCount + 1,
        firstRowId: state.firstRowId ?? delta.row.rowId,
      };
    }
    case "row.upserted": {
      const index = state.rows.findLastIndex(
        (entry) => entry.rowId === delta.row.rowId,
      );
      if (index === -1) return state;
      const rows = [...state.rows];
      rows[index] = delta.row;
      return { ...state, rows };
    }
    case "row.delta": {
      const index = state.rows.findLastIndex(
        (entry) => entry.rowId === delta.rowId,
      );
      const target = index === -1 ? undefined : state.rows[index];
      if (target === undefined) return state;
      const updated = appendToRow(target, delta.path, delta.append);
      if (updated === target) return state;
      const rows = state.rows.slice();
      rows[index] = updated;
      advanceConversationRowsPartition(state.rows, rows, index);
      return { ...state, rows };
    }
    case "row.removed": {
      const rows = state.rows.filter((entry) => entry.rowId < delta.fromRowId);
      const removed = state.rows.length - rows.length;
      const removesEntireActiveBranch =
        state.firstRowId !== null && delta.fromRowId <= state.firstRowId;
      return {
        ...state,
        rows,
        totalCount: removesEntireActiveBranch
          ? 0
          : Math.max(0, state.totalCount - removed),
        firstRowId: removesEntireActiveBranch ? null : state.firstRowId,
      };
    }
    case "state.updated": {
      const patch = delta.patch;
      return {
        ...state,
        control: patch.control ?? state.control,
        meta: patch.meta ?? state.meta,
        usage: patch.usage ?? state.usage,
        pendingInteractions:
          patch.pendingInteractions ?? state.pendingInteractions,
        inputRouting: patch.inputRouting ?? state.inputRouting,
        queue: patch.queue ?? state.queue,
        todos: patch.todos ?? state.todos,
        subagents: patch.subagents ?? state.subagents,
        backgroundWorks: patch.backgroundWorks ?? state.backgroundWorks,
        // goal 键缺席（旧 Host 或无关补丁）保持原值；显式 null = 已清除。
        goal: patch.goal !== undefined ? patch.goal : state.goal,
        revision: patch.revision ?? state.revision,
      };
    }
  }
}

/**
 * 还有更早历史可拉 ⇔ 窗口首行不是全序首行（firstRowId 判定）。
 * 照 ZCode `conversationProjectionStore.ts` 的同名纯函数；空窗口/未知 firstRowId 一律 false。
 */
export function hasOlderRows(
  rows: readonly ConversationRow[],
  firstRowId: number | null,
): boolean {
  const first = rows[0];
  if (!first || firstRowId === null) return false;
  return first.rowId > firstRowId;
}

/**
 * rows/range 结果并入本地窗口：按 rowId 键控、只收窗口首行之前的行、前插。
 * 返回 null 表示无可并入行（窗口无变化，调用方不换引用）。
 */
export function mergeOlderRows(
  window: readonly ConversationRow[],
  fetched: readonly ConversationRow[],
): ConversationRow[] | null {
  const firstRowId = window[0]?.rowId ?? Number.POSITIVE_INFINITY;
  const older = fetched.filter((row) => row.rowId < firstRowId);
  if (older.length === 0) return null;
  return [...older, ...window];
}

/** 流式追加：路径不存在或行类型不匹配时 no-op（协议保证不会发生）。 */
function appendToRow(
  row: ConversationRow,
  path: "text" | "inputText" | "output.text" | "summaryText",
  append: string,
): ConversationRow {
  switch (path) {
    case "text":
      if (row.kind === "assistantText" || row.kind === "reasoning") {
        return { ...row, text: row.text + append };
      }
      return row;
    case "inputText":
      if (row.kind === "toolCall") {
        return { ...row, inputText: row.inputText + append };
      }
      return row;
    case "output.text":
      if (row.kind === "toolCall" && row.output) {
        return {
          ...row,
          output: { ...row.output, text: row.output.text + append },
        };
      }
      return row;
    case "summaryText":
      // subagent 行（ZCode 的 summaryText 宿主）尚未实现。
      return row;
  }
}
