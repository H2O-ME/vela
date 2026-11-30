import type { TurnHeaderOrigin } from "@vela/shared";

/**
 * 后台任务通知队列（ZCode runtime command queue 中
 * `mode: "task-notification"` 命令的 Vela 子集）。
 *
 * 为什么单独成文件：它是独立的状态所有权（"哪些通知还没投进父会话"），
 * 且 runtime 已到行数上限。语义照 ZCode `enqueueBackgroundTaskNotification`
 * + 轮尾 drain：会话忙则排队、空闲即投递；FIFO；用户输入队列优先
 * （投递发生在 `queue.afterTurn` 之后）。
 *
 * 与用户输入队列（SessionInputQueue）刻意分开：通知不是用户输入——
 * 不进队列面板、不可编辑/删除/立即发送，UI 按 `backgroundResult` 轮渲染。
 */

export interface BackgroundNotificationDelivery {
  /**
   * 投递一帧后台通知（开 `origin: "backgroundResult"` 的新轮）。
   * 由 runtime 提供，必须自行吞掉同步异常之外的失败（记日志）。
   */
  (sessionId: string, text: string): void;
}

export const BACKGROUND_RESULT_ORIGIN: TurnHeaderOrigin = "backgroundResult";

export class SessionBackgroundNotifications {
  private readonly pending = new Map<string, string[]>();

  constructor(private readonly deliver: BackgroundNotificationDelivery) {}

  /**
   * 入队一条通知；`isBusy` 由调用方给（runtime 的 activeTurns 是唯一权威，
   * 本类不持有执行状态）。空闲时立即尝试投递队首。
   */
  enqueue(sessionId: string, text: string, isBusy: boolean): void {
    const list = this.pending.get(sessionId);
    if (list) {
      list.push(text);
    } else if (isBusy) {
      this.pending.set(sessionId, [text]);
      return;
    } else {
      this.deliver(sessionId, text);
      return;
    }
    this.drainIfIdle(sessionId, isBusy);
  }

  /** 轮尾（或入队后）投递：忙则整体留队；空闲取队首。 */
  drainIfIdle(sessionId: string, isBusy: boolean): void {
    if (isBusy) return;
    const list = this.pending.get(sessionId);
    if (!list || list.length === 0) {
      this.pending.delete(sessionId);
      return;
    }
    const next = list.shift() as string;
    if (list.length === 0) this.pending.delete(sessionId);
    this.deliver(sessionId, next);
  }

  forget(sessionId: string): void {
    this.pending.delete(sessionId);
  }

  clear(): void {
    this.pending.clear();
  }
}
