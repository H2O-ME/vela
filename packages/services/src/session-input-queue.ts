import type {
  ChatAttachmentRef,
  ConversationRowOf,
  QueueItem,
  QueueState,
} from "@vela/shared";
import { createId, nowMs } from "@vela/shared";
import type { SessionQueueRepository } from "./session-queue-repository.js";

/**
 * 会话输入队列。SQLite 保存输入，当前 Host 决定是否自动开始下一轮。
 *
 * 逐条对齐 ZCode `zcode-protocol-v4` 的 queue 段与 `ConversationQueuePanel` 命令：
 * - 运行中提交入队（`inputRouting.mode=enqueue`），turn 正常结束后按序续跑；
 * - 中断 / 失败暂停自动续跑并保留内容（`autoDrain=false` + `pauseReason`）；
 * - `sendQueuedNow` 立即发送：停止当前 turn 并消费选中的那一项；
 * - `setAutoDrain` 恢复：idle 立即消费队首，运行中只"武装"。
 *
 * 冷启动后，尚未交接给对话历史的输入暂停等待用户确认。
 * 每次变化都通过 `onChange` 走会话帧通道，客户端只认 seq。
 *
 */
export interface SessionInputQueueDeps {
  store: SessionQueueRepository;
  isRunning(sessionId: string): boolean;
  cancel(sessionId: string): void;
  /** 启动一轮执行；失败时由调用方通过 `restore` 把文本（与附件）放回队首。 */
  startTurn(sessionId: string, item: QueueItem): void;
  /** 队列状态变化后广播 `state.updated`。 */
  onChange(sessionId: string): void;
}

export type QueuePauseReason = NonNullable<QueueState["pauseReason"]>;

function createQueueItem(
  text: string,
  attachments?: readonly ChatAttachmentRef[],
  modelInput?: string,
  commandKind?: QueueItem["commandKind"],
  modelSelection?: QueueItem["modelSelection"],
): QueueItem {
  return {
    ...(commandKind ? { commandKind } : {}),
    ...(modelSelection ? { modelSelection } : {}),
    queueItemId: createId("q"),
    text,
    ...(attachments?.length ? { attachments: [...attachments] } : {}),
    ...(modelInput ? { modelInput } : {}),
    state: "queued",
    createdAt: nowMs(),
  };
}

export class SessionInputQueue {
  private readonly paused = new Map<string, QueuePauseReason>();
  private closing = false;

  constructor(private readonly deps: SessionInputQueueDeps) {
    for (const sessionId of deps.store.recover()) this.paused.set(sessionId, "restarted");
  }

  stateFor(sessionId: string): QueueState {
    // 返回值必须是副本：快照 / 状态补丁不应持有内部数组引用，
    // 否则下一次入队会悄悄改掉已经发出去的快照对象。
    const pauseReason = this.paused.get(sessionId);
    return {
      items: this.deps.store.items(sessionId).map(({ modelInput: _prompt, ...item }) => item),
      autoDrain: pauseReason === undefined,
      ...(pauseReason === undefined ? {} : { pauseReason }),
    };
  }

  /**
   * 追加一条输入。
   *
   * 入队**不写行**：队列项在消费前不是对话内容（ZCode 同规则），
   * 出队时由 runtime 落 userInput 行。
   */
  enqueue(
    sessionId: string,
    text: string,
    attachments?: readonly ChatAttachmentRef[],
    modelInput?: string,
    commandKind?: QueueItem["commandKind"],
    modelSelection?: QueueItem["modelSelection"],
  ): QueueItem {
    const item = createQueueItem(text, attachments, modelInput, commandKind, modelSelection);
    this.save(sessionId, [...this.deps.store.items(sessionId), item]);
    return item;
  }

  remove(sessionId: string, queueItemId: string): void {
    const items = this.deps.store.items(sessionId);
    const index = items.findIndex((item) => item.queueItemId === queueItemId);
    if (index === -1 || items[index]?.state === "promoting") return;
    items.splice(index, 1);
    this.save(sessionId, items);
  }

  /** 原地替换队列项文本（ZCode `editQueueItem`；单窗口无编辑锁，不做 CAS）。 */
  edit(sessionId: string, queueItemId: string, text: string, modelInput?: string): void {
    const items = this.deps.store.items(sessionId);
    const index = items.findIndex((item) => item.queueItemId === queueItemId);
    const item = items[index];
    if (!item || item.state !== "queued") throw new Error("queue.not-found");
    const { modelInput: _previous, ...original } = item;
    items[index] = { ...original, text, ...(modelInput !== undefined ? { modelInput } : {}) };
    this.save(sessionId, items);
  }

  /**
   * 重排（ZCode `reorderQueueItem`）：插到 `beforeQueueItemId` 之前，
   * null 表示移到队尾。目标不存在视为协议违规，整次调用失败。
   */
  reorder(sessionId: string, queueItemId: string, beforeQueueItemId: string | null): void {
    const items = this.deps.store.items(sessionId);
    const index = items.findIndex((item) => item.queueItemId === queueItemId);
    if (items[index]?.state !== "queued") throw new Error("queue.not-found");
    const target = beforeQueueItemId === null
      ? items.length
      : items.findIndex((entry) => entry.queueItemId === beforeQueueItemId && entry.state === "queued");
    if (target === -1) throw new Error("queue.not-found");
    if (index === target) return;
    const [item] = items.splice(index, 1);
    items.splice(index < target ? target - 1 : target, 0, item!);
    this.save(sessionId, items);
  }

  /**
   * 抢占当前 turn（ZCode `requestedDelivery=startNow` 的原子语义）：
   * 运行中时把每条抢占请求放在普通队列之前，保持抢占请求相互之间的次序。
   */
  preemptWith(
    sessionId: string,
    text: string,
    attachments?: readonly ChatAttachmentRef[],
    modelInput?: string,
    commandKind?: QueueItem["commandKind"],
    modelSelection?: QueueItem["modelSelection"],
  ): void {
    this.promoteOrStart(sessionId, createQueueItem(text, attachments, modelInput, commandKind, modelSelection));
  }

  /**
   * 立即发送某一项（ZCode `sendQueuedNow`）：停止当前 turn 并消费它。
   */
  sendNow(sessionId: string, queueItemId: string): void {
    const items = this.deps.store.items(sessionId);
    const index = items.findIndex((item) => item.queueItemId === queueItemId);

    const item = items[index];
    if (!item) throw new Error("queue.not-found");
    if (item.state === "promoting") return;
    items.splice(index, 1);
    this.promoteOrStart(sessionId, item, items);
  }

  private promoteOrStart(sessionId: string, item: QueueItem, items = this.deps.store.items(sessionId)): void {
    if (!this.deps.isRunning(sessionId)) {
      this.save(sessionId, items, item);
      this.deps.startTurn(sessionId, item);
      return;
    }
    const firstQueued = items.findIndex((entry) => entry.state === "queued");
    items.splice(firstQueued === -1 ? items.length : firstQueued, 0, { ...item, state: "promoting" });
    this.save(sessionId, items);
    this.deps.cancel(sessionId);
  }

  /** 用户停止时仍未启动的抢占项回到队列，让用户决定是否继续。 */
  cancelPromotions(sessionId: string): void {
    const items = this.deps.store.items(sessionId);
    if (!items.some((item) => item.state === "promoting")) return;
    this.save(sessionId, items.map((item) => ({ ...item, state: "queued" })));
  }

  /**
   * 恢复 / 暂停自动续跑（ZCode `setAutoDrain`）。
   *
   * idle 时恢复立即消费队首；运行中只"武装"，等本轮正常结束再消费。
   */
  setAutoDrain(sessionId: string, autoDrain: boolean): void {
    if (autoDrain) this.paused.delete(sessionId);
    else this.paused.set(sessionId, "manual");
    this.deps.onChange(sessionId);
    if (autoDrain) this.drainIfIdle(sessionId);
  }

  /**
   * turn 结束后的队列推进。
   *
   * - 有 promoted：无论本次是正常结束还是被停止，都先跑它；
   * - 用户中断 / 失败：暂停并保留内容（ZCode `chat.queue.paused.*` 文案）；
   * - 正常结束：按 autoDrain 消费队首（ZCode `assistantComplete` 即消费）。
   */
  afterTurn(
    sessionId: string,
    outcome: ConversationRowOf<"turnHeader">["state"],
  ): void {
    if (this.closing) return;
    if (outcome === "failed") this.cancelPromotions(sessionId);
    const items = this.deps.store.items(sessionId);
    if (items[0]?.state === "promoting") {
      this.startNext(sessionId, items);
      return;
    }

    if (outcome === "completedInterrupted" || outcome === "failed") {
      // 队列为空时不制造"暂停"状态：没有内容可续跑，横幅会变成噪音。
      if (items.length && !this.paused.has(sessionId)) {
        this.paused.set(sessionId, outcome === "completedInterrupted" ? "stopped" : "error");
        this.deps.onChange(sessionId);
      }
      return;
    }
    if (!this.paused.has(sessionId) && !this.deps.isRunning(sessionId)) this.startNext(sessionId, items);
  }

  /** 启动失败时把文本（与附件）放回队首：用户输入的意图不能因为一次配置错误消失。 */
  restore(
    sessionId: string,
    queueItemId: string,
  ): void {
    if (this.closing || !this.deps.store.restore(sessionId, queueItemId)) return;
    this.paused.set(sessionId, "error");
    this.deps.onChange(sessionId);
  }

  forget(sessionId: string): void {
    this.deps.store.forget(sessionId);
    this.paused.delete(sessionId);
  }

  clear(): void {
    this.closing = true;
    this.paused.clear();
  }

  private drainIfIdle(sessionId: string): void {
    if (this.closing || this.deps.isRunning(sessionId) || this.paused.has(sessionId)) return;
    this.startNext(sessionId);
  }

  private startNext(sessionId: string, items = this.deps.store.items(sessionId)): void {
    const [next, ...remaining] = items;
    if (!next) return;
    this.save(sessionId, remaining, next);
    this.deps.startTurn(sessionId, next);
  }

  private save(sessionId: string, items: QueueItem[], starting?: QueueItem): void {
    this.deps.store.replace(sessionId, items, starting);
    this.deps.onChange(sessionId);
  }
}
