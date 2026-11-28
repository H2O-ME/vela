import type {
  ChatAttachmentRef,
  ConversationRowOf,
  QueueItem,
  QueueState,
} from "@vela/shared";
import { createId, nowMs } from "@vela/shared";

/**
 * 会话输入队列（Host 内存权威）。
 *
 * 逐条对齐 ZCode `zcode-protocol-v4` 的 queue 段与 `ConversationQueuePanel` 命令：
 * - 运行中提交入队（`inputRouting.mode=enqueue`），turn 正常结束后按序续跑；
 * - 中断 / 失败暂停自动续跑并保留内容（`autoDrain=false` + `pauseReason`）；
 * - `sendQueuedNow` 立即发送：停止当前 turn 并消费选中的那一项；
 * - `setAutoDrain` 恢复：idle 立即消费队首，运行中只"武装"。
 *
 * 队列**不落库**：Host 进程退出即丢，由用户决定是否重发（ZCode 同一裁决）。
 * 每次变化都通过 `onChange` 走会话帧通道，客户端只认 seq。
 *
 * 从 SessionRuntime 拆出：它只需要"当前是否在跑 / 停止一轮 / 开始一轮"三个事实，
 * 不认识投影、权限与持久化。
 */
export interface SessionInputQueueDeps {
  isRunning(sessionId: string): boolean;
  cancel(sessionId: string): void;
  /** 启动一轮执行；失败时由调用方通过 `restore` 把文本（与附件）放回队首。 */
  startTurn(
    sessionId: string,
    text: string,
    attachments?: readonly ChatAttachmentRef[],
  ): void;
  /** 队列状态变化后广播 `state.updated`。 */
  onChange(sessionId: string): void;
}

export type QueuePauseReason = "stopped" | "manual" | "error";

interface PromotedInput {
  text: string;
  attachments?: readonly ChatAttachmentRef[];
}

export class SessionInputQueue {
  private readonly queues = new Map<string, QueueItem[]>();
  /** `sendQueuedNow` 选中的输入：它要越过"用户停止不续跑"的规则。 */
  private readonly promoted = new Map<string, PromotedInput>();
  private readonly paused = new Map<string, QueuePauseReason>();

  constructor(private readonly deps: SessionInputQueueDeps) {}

  stateFor(sessionId: string): QueueState {
    // 返回值必须是副本：快照 / 状态补丁不应持有内部数组引用，
    // 否则下一次入队会悄悄改掉已经发出去的快照对象。
    const pauseReason = this.paused.get(sessionId);
    return {
      items: [...(this.queues.get(sessionId) ?? [])],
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
  ): QueueItem {
    const item: QueueItem = {
      queueItemId: createId("q"),
      text,
      ...(attachments && attachments.length > 0 ? { attachments: [...attachments] } : {}),
      state: "queued",
      createdAt: nowMs(),
    };
    const items = this.queues.get(sessionId);
    if (items) items.push(item);
    else this.queues.set(sessionId, [item]);
    this.deps.onChange(sessionId);
    return item;
  }

  remove(sessionId: string, queueItemId: string): void {
    const items = this.queues.get(sessionId);
    if (!items) return;
    const index = items.findIndex((item) => item.queueItemId === queueItemId);
    if (index === -1) return;
    items.splice(index, 1);
    this.dropIfEmpty(sessionId);
    this.deps.onChange(sessionId);
  }

  /** 原地替换队列项文本（ZCode `editQueueItem`；单窗口无编辑锁，不做 CAS）。 */
  edit(sessionId: string, queueItemId: string, text: string): void {
    const items = this.queues.get(sessionId);
    const index = items?.findIndex((item) => item.queueItemId === queueItemId) ?? -1;
    if (!items || index === -1 || items[index]?.state !== "queued") {
      throw new Error("queue.not-found");
    }
    const item = items[index];
    if (!item) throw new Error("queue.not-found");
    items[index] = { ...item, text };
    this.deps.onChange(sessionId);
  }

  /**
   * 重排（ZCode `reorderQueueItem`）：插到 `beforeQueueItemId` 之前，
   * null 表示移到队尾。目标不存在视为协议违规，整次调用失败。
   */
  reorder(sessionId: string, queueItemId: string, beforeQueueItemId: string | null): void {
    const items = this.queues.get(sessionId);
    const index = items?.findIndex((item) => item.queueItemId === queueItemId) ?? -1;
    if (!items || index === -1) throw new Error("queue.not-found");
    const [item] = items.splice(index, 1);
    if (!item) throw new Error("queue.not-found");
    if (beforeQueueItemId === null) {
      items.push(item);
    } else {
      const target = items.findIndex((entry) => entry.queueItemId === beforeQueueItemId);
      if (target === -1) throw new Error("queue.not-found");
      items.splice(target, 0, item);
    }
    this.deps.onChange(sessionId);
  }

  /**
   * 抢占当前 turn（ZCode `requestedDelivery=startNow` 的原子语义）：
   * 立即发送给定文本，**不经过队列接纳**，已排队的内容原样保留。
   * 运行中复用 promoted 通道：被抢占的 turn 收口后立即跑新文本，
   * 且不触发「用户停止」的队列暂停——抢占不是停止。
   */
  preemptWith(
    sessionId: string,
    text: string,
    attachments?: readonly ChatAttachmentRef[],
  ): void {
    if (!this.deps.isRunning(sessionId)) {
      this.deps.startTurn(sessionId, text, attachments);
      return;
    }
    this.promoted.set(sessionId, {
      text,
      ...(attachments && attachments.length > 0 ? { attachments } : {}),
    });
    this.deps.cancel(sessionId);
  }

  /**
   * 立即发送某一项（ZCode `sendQueuedNow`）：停止当前 turn 并消费它。
   */
  sendNow(sessionId: string, queueItemId: string): void {
    const items = this.queues.get(sessionId);
    const index = items?.findIndex((item) => item.queueItemId === queueItemId) ?? -1;
    if (!items || index === -1) throw new Error("queue.not-found");

    const [item] = items.splice(index, 1);
    if (!item) throw new Error("queue.not-found");
    this.dropIfEmpty(sessionId);
    this.deps.onChange(sessionId);

    if (this.deps.isRunning(sessionId)) {
      this.promoted.set(sessionId, {
        text: item.text,
        ...(item.attachments ? { attachments: item.attachments } : {}),
      });
      this.deps.cancel(sessionId);
      return;
    }
    this.deps.startTurn(sessionId, item.text, item.attachments);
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
    const promoted = this.promoted.get(sessionId);
    if (promoted !== undefined) {
      this.promoted.delete(sessionId);
      this.deps.startTurn(sessionId, promoted.text, promoted.attachments);
      return;
    }

    if (outcome === "completedInterrupted" || outcome === "failed") {
      // 队列为空时不制造"暂停"状态：没有内容可续跑，横幅会变成噪音。
      if (this.queues.has(sessionId) && !this.paused.has(sessionId)) {
        this.paused.set(sessionId, outcome === "completedInterrupted" ? "stopped" : "error");
        this.deps.onChange(sessionId);
      }
      return;
    }
    this.drainIfIdle(sessionId);
  }

  /** 启动失败时把文本（与附件）放回队首：用户输入的意图不能因为一次配置错误消失。 */
  restore(
    sessionId: string,
    text: string,
    attachments?: readonly ChatAttachmentRef[],
  ): void {
    const items = this.queues.get(sessionId) ?? [];
    items.unshift({
      queueItemId: createId("q"),
      text,
      ...(attachments && attachments.length > 0 ? { attachments: [...attachments] } : {}),
      state: "queued",
      createdAt: nowMs(),
    });
    this.queues.set(sessionId, items);
    this.deps.onChange(sessionId);
  }

  forget(sessionId: string): void {
    this.queues.delete(sessionId);
    this.promoted.delete(sessionId);
    this.paused.delete(sessionId);
  }

  clear(): void {
    this.queues.clear();
    this.promoted.clear();
    this.paused.clear();
  }

  private drainIfIdle(sessionId: string): void {
    if (this.deps.isRunning(sessionId) || this.paused.has(sessionId)) return;
    const items = this.queues.get(sessionId);
    const next = items?.[0];
    if (!items || !next) return;
    items.shift();
    this.dropIfEmpty(sessionId);
    this.deps.onChange(sessionId);
    this.deps.startTurn(sessionId, next.text, next.attachments);
  }

  private dropIfEmpty(sessionId: string): void {
    if ((this.queues.get(sessionId)?.length ?? 0) === 0) this.queues.delete(sessionId);
  }
}
