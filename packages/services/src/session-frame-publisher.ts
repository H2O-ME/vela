import type {
  BackgroundBashJob,
  ConversationFrame,
  ConversationRow,
  DeltaOp,
  InputRouting,
  PendingInteraction,
  QueueState,
  SessionControl,
  SessionUsageState,
  StatePatch,
  SubagentProjectionState,
  TodoItem,
  WireConversationRow,
  GoalState,
} from "@vela/shared";
import { PROTOCOL_LIMITS, nowMs } from "@vela/shared";
import { Emitter, type Event } from "@vela/rpc";
import type { SessionRepository } from "./session-repository.js";
import { buildSnapshotFrame, projectDisplayRow } from "./session-snapshot.js";
import type { NewRowPartial } from "./session-turn-projection.js";

/**
 * 会话帧通道：行写入 + 状态补丁 + 订阅分发。
 *
 * 从 SessionRuntime 拆出来的唯一理由是职责耦合度已经超过单文件上限，不是新概念：
 * ZCode 里"帧发布"同样是有状态对象（`bootstrap/src/zcode-protocol-v4` 的
 * projection + emitter），runtime 只调用它，不自己拼帧。
 *
 * **seq 所有权在本类**：行与状态补丁都走同一个单调序号，客户端只认 seq 连续。
 * 快照内容由上层（runtime）提供，本类不认识 turn / 权限 / 工具。
 */
export interface SessionFrameSnapshotInput {
  control: SessionControl;
  usage: SessionUsageState;
  pendingInteractions: PendingInteraction[];
  inputRouting: InputRouting;
  queue: QueueState;
  todos: TodoItem[];
  subagents: SubagentProjectionState;
  backgroundWorks?: BackgroundBashJob[];
  /** 会话目标投影；缺席 = 从未设过（快照不带该键，客户端按 null 处理）。 */
  goal?: GoalState | null;
}

export interface SessionFramePublisherDeps {
  sessions: SessionRepository;
  /** 快照里的控制面 / 用量 / 挂起交互由 runtime 提供（它才是这些状态的所有者）。 */
  snapshotInput(sessionId: string): SessionFrameSnapshotInput;
}

export class SessionFramePublisher {
  private readonly emitters = new Map<string, Emitter<ConversationFrame>>();
  private readonly streaming = new Map<string, {
    fromSeq: number;
    toSeq: number;
    delta: Extract<DeltaOp, { op: "row.delta" }>;
    timer: ReturnType<typeof setTimeout>;
  }>();

  constructor(private readonly deps: SessionFramePublisherDeps) {}

  /**
   * 订阅会话帧。返回退订函数（照 ZCode 的 `Event` 形制）。
   *
   * 第一个订阅者加入时会立即收到一帧全量 snapshot——客户端不必
   * "先拉一次再订阅"，消除了两者之间的竞态窗口。
   */
  onDidEmitFrame(sessionId: string): Event<ConversationFrame> {
    let emitter = this.emitters.get(sessionId);
    if (!emitter) {
      emitter = new Emitter<ConversationFrame>();
      this.emitters.set(sessionId, emitter);
    }
    const target = emitter;
    return (listener) => {
      // 先给旧监听者发完已持久化的增量。新监听者从快照水位起步，不重复追加。
      this.flushStreaming(sessionId);
      const disposable = target.event(listener);
      // snapshot 在订阅**之后**投递：既要保证新订阅者立刻有数据，
      // 也要保证它不会错过 snapshot 与首帧 delta 之间的任何一条。
      const snapshot = this.buildSnapshot(sessionId);
      if (snapshot) listener(snapshot);
      return {
        dispose: () => {
          disposable.dispose();
          // 只删除仍指向自己的 map 项：forgetSession 换过 emitter 后，旧订阅迟到的
          // dispose 不能把新 emitter 摘掉。
          if (
            target.listenerCount() === 0 &&
            this.emitters.get(sessionId) === target
          ) {
            this.flushStreaming(sessionId, false);
            this.emitters.delete(sessionId);
          }
        },
      };
    };
  }

  appendRow(
    sessionId: string,
    turnId: string,
    partial: NewRowPartial,
    queueItemId?: string,
  ): WireConversationRow {
    const rowId = this.deps.sessions.allocateRowId(sessionId);
    const row = {
      rowId,
      turnId,
      createdAt: nowMs(),
      ...partial,
    } as WireConversationRow;
    const seq = this.deps.sessions.appendRow(sessionId, row, queueItemId);
    this.broadcast(sessionId, seq, [{ op: "row.appended", row }]);
    return row;
  }

  updateRow(sessionId: string, row: ConversationRow, op: DeltaOp): void {
    // 只有 wire 行会被写回存储；unreadable 占位行只存在于消费端。
    if (row.kind === "unreadable") return;
    const seq = this.deps.sessions.replaceRow(sessionId, row);
    this.broadcast(sessionId, seq, [op]);
  }

  publishPersistedRow(sessionId: string, seq: number, row: WireConversationRow): void {
    this.broadcast(sessionId, seq, [{ op: "row.upserted", row }]);
  }

  /**
   * 广播状态补丁。
   *
   * 状态变化必须**推进 seq**：客户端只在 fromSeq === 本地 seq 时应用。
   * 曾经复用 currentSeq，导致每个状态转换都被判成断档并整轮 resync。
   *
   * `revision` 与 seq 同源：Vela 只有一条帧流，没有 ZCode 那种"帧序号 +
   * 状态版本"两条独立计数器，用一个单调序号同时表达两者不会产生歧义。
   */
  broadcastState(sessionId: string, patch: StatePatch): void {
    // 会话可能已被删除（删除后到达的收尾 patch）：不对不存在的会话推进序号。
    if (!this.deps.sessions.findById(sessionId)) return;
    this.deps.sessions.bumpSeq(sessionId);
    const seq = this.deps.sessions.currentSeq(sessionId);
    this.broadcast(sessionId, seq, [
      { op: "state.updated", patch: { ...patch, revision: seq } },
    ]);
  }

  buildSnapshot(sessionId: string): ConversationFrame | null {
    const session = this.deps.sessions.findById(sessionId);
    if (!session) return null;
    const input = this.deps.snapshotInput(sessionId);
    // 快照只带尾部窗口：只读窗口行数即可，不再 JSON.parse 整段历史。
    // totalCount 用轻量 COUNT（窗口长度 ≠ 会话总行数，错值会让客户端误判 hasMore）。
    const rows = this.deps.sessions.readTailRows(
      sessionId,
      PROTOCOL_LIMITS.snapshotTailWindowRows,
    );
    const total = this.deps.sessions.countRows(sessionId);
    // firstRowId 必须取全会话最小 rowId：rows 只是尾窗，拿它的首行会让
    // 客户端 hasOlderRows 恒 false，超过 60 行的会话永远无法向上加载。
    const firstRowId = this.deps.sessions.firstRowId(sessionId);
    return buildSnapshotFrame({
      session,
      rows,
      totalCount: total,
      firstRowId,
      seq: this.deps.sessions.currentSeq(sessionId),
      control: input.control,
      usage: input.usage,
      pendingInteractions: input.pendingInteractions,
      inputRouting: input.inputRouting,
      queue: input.queue,
      todos: input.todos,
      subagents: input.subagents,
      backgroundWorks: input.backgroundWorks,
      ...(input.goal !== undefined ? { goal: input.goal } : {}),
    });
  }

  /** 会话删除后的通道清理；订阅者迟到的 dispose 由上面的 identity 检查兜住。 */
  forget(sessionId: string): void {
    this.flushStreaming(sessionId, false);
    const emitter = this.emitters.get(sessionId);
    emitter?.dispose();
    this.emitters.delete(sessionId);
  }

  dispose(): void {
    for (const sessionId of this.streaming.keys()) this.flushStreaming(sessionId, false);
    for (const emitter of this.emitters.values()) emitter.dispose();
    this.emitters.clear();
  }

  /**
   * 广播增量。
   *
   * 只有存在监听者时才构造并投递：`Emitter.listenerCount()` 为 0 时直接返回，
   * 避免"没人看也在算帧"的浪费（与 ZCode 的 `Emitter` 懒语义一致）。
   *
   * 帧大小上限照 ZCode `PROTOCOL_V4_LIMITS.maxFrameBytes`：超限帧直接丢弃，
   * 客户端靠 seq 断档 resync。绝不发送半截帧——那会让客户端解析失败，
   * 进而停在一个更糟的状态。
   */
  private broadcast(sessionId: string, seq: number, deltas: DeltaOp[]): void {
    if (!this.emitters.get(sessionId)?.listenerCount()) return;
    // 首段是 row.appended，立即发。仅合并连续且目标相同的文本追加，
    // 结构变化、审批、终态和断档都是硬边界。持久层 seq 不变。
    const delta = deltas[0];
    const pending = this.streaming.get(sessionId);
    if (deltas.length === 1 && delta?.op === "row.delta") {
      if (pending && pending.toSeq === seq - 1 && pending.delta.rowId === delta.rowId &&
          pending.delta.path === delta.path && pending.delta.append.length + delta.append.length <= 32768) {
        pending.toSeq = seq;
        pending.delta.append += delta.append;
        return;
      }
      this.flushStreaming(sessionId);
      this.streaming.set(sessionId, {
        fromSeq: seq - 1, toSeq: seq, delta: { ...delta },
        timer: setTimeout(() => this.flushStreaming(sessionId), 16),
      });
      return;
    }
    this.flushStreaming(sessionId);
    this.emit(sessionId, seq - 1, seq, deltas);
  }

  private flushStreaming(sessionId: string, deliver = true): void {
    const pending = this.streaming.get(sessionId);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.streaming.delete(sessionId);
    if (deliver) this.emit(sessionId, pending.fromSeq, pending.toSeq, [pending.delta]);
  }

  private emit(sessionId: string, fromSeq: number, seq: number, deltas: DeltaOp[]): void {
    const emitter = this.emitters.get(sessionId);
    if (!emitter?.listenerCount()) return;
    // 只有结构行能携带模型上下文。高频文本追加不做额外映射。
    const visible = deltas.length === 1 && deltas[0]?.op === "row.delta" ? deltas : deltas.map((op) =>
      op.op === "row.appended" || op.op === "row.upserted" ? { ...op, row: projectDisplayRow(op.row) } : op,
    );
    const frame: ConversationFrame = {
      subscriptionId: sessionId,
      fromSeq,
      toSeq: seq,
      payload: { kind: "deltas", deltas: visible },
    };
    if (
      Buffer.byteLength(JSON.stringify(frame), "utf8") >
      PROTOCOL_LIMITS.maxFrameBytes
    ) {
      return;
    }
    emitter.fire(frame);
  }
}
