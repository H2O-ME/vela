import type {
  ConversationFrame,
  ConversationRow,
  InputRouting,
  PendingInteraction,
  QueueState,
  Session,
  SessionControl,
  SessionErrorInfo,
  SessionUsageState,
  TodoItem,
  WireConversationRow,
} from "@vela/shared";
import {
  PROTOCOL_LIMITS,
  PROTOCOL_VERSION,
  displayConversationRowSchema,
} from "@vela/shared";

/**
 * 会话状态的纯投影：把"持久事实 + 运行中事实"合成为控制面与快照。
 *
 * 从 `session-runtime.ts` 拆出（行数上限与职责双重原因）：
 * 这里没有任何 IO 与可变状态，输入齐全就能算出输出，便于单独测试。
 */

/** 控制面。`active` 是运行中 turn 的最小事实，不把编排对象 leak 进来。 */
export function projectControl(input: {
  session: Session | null;
  active: { stopping: boolean } | undefined;
  lastError: SessionErrorInfo | null;
}): SessionControl {
  const active = input.active;
  return {
    phase: input.session?.phase ?? "draft",
    sessionEnded: input.session?.sessionEnded ?? false,
    canStop: active !== undefined,
    stopState:
      active === undefined
        ? "idle"
        : active.stopping
          ? "stopping"
          : "stoppable",
    stopTargetKind: active === undefined ? "unknown" : "assistant",
    lastError: input.lastError,
  };
}

/**
 * 行日志代际。
 *
 * Vela 的行日志只追加、从不重写，因此代际由会话创建时间派生且永不变更。
 * 将来若实现日志重写（压缩落盘、fork），必须在这里改成一个会变化的标识。
 */
export function logEpochOf(session: Session): string {
  return "epoch:1:" + session.id + ":" + String(session.createdAt);
}

/**
 * 快照帧。尾部窗口 + 全序计数，形状照 ZCode `conversationSnapshotSchema`。
 *
 * 快照只带尾部窗口：会话越长，每次重连搬运的行越多，而用户实际只从尾部回看。
 * `totalCount` / `firstRowId` 让客户端知道上面还有没有内容。
 */
export function buildSnapshotFrame(input: {
  session: Session;
  rows: readonly WireConversationRow[];
  /**
   * 全量行数。rows 只带尾部窗口时必须单独传——
   * `rows.length` 是窗口大小，不是会话总行数，错值会让客户端误判 hasMore。
   */
  totalCount?: number;
  seq: number;
  control: SessionControl;
  usage: SessionUsageState;
  pendingInteractions: PendingInteraction[];
  inputRouting: InputRouting;
  queue: QueueState;
  todos: TodoItem[];
}): ConversationFrame {
  const window = toDisplayWindow(
    input.rows.slice(-PROTOCOL_LIMITS.snapshotTailWindowRows),
  );
  return {
    subscriptionId: input.session.id,
    fromSeq: 0,
    toSeq: input.seq,
    payload: {
      kind: "snapshot",
      protocolVersion: PROTOCOL_VERSION,
      sessionId: input.session.id,
      logEpoch: logEpochOf(input.session),
      seq: input.seq,
      revision: input.seq,
      control: input.control,
      meta: {
        title: input.session.title,
        titleSource: input.session.titleSource,
      },
      usage: input.usage,
      pendingInteractions: input.pendingInteractions,
      inputRouting: input.inputRouting,
      queue: input.queue,
      todos: input.todos,
      rows: {
        window,
        totalCount: input.totalCount ?? input.rows.length,
        firstRowId: input.rows[0]?.rowId ?? null,
      },
    },
  };
}

/**
 * 逐行降级：旧版本写入的行类型（turnDivider/notice）按 `unreadable` 占位行下发。
 *
 * 发送端不能因此拒掉整份快照——那会让历史里存在旧行的会话永久打不开。
 * 连身份字段（rowId/turnId/createdAt）都缺失的行无法定位，只能丢弃：
 * 它们本来就无法参与排序与 upsert。
 */
function toDisplayWindow(
  rows: readonly WireConversationRow[],
): ConversationRow[] {
  const window: ConversationRow[] = [];
  for (const row of rows) {
    const parsed = displayConversationRowSchema.safeParse(row);
    if (parsed.success) window.push(parsed.data);
  }
  return window;
}
