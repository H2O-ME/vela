/**
 * Transport 是 JSON-RPC 的唯一传输缝隙。
 *
 * 任何信道只要能把"一条消息"原样送达对端，就能接入全部的 RPC 能力：
 *   - MessagePort（Electron renderer ↔ host）
 *   - 进程内队列（测试 / 同进程模块）
 *   - WebSocket / stdio（未来的远程连接）
 *
 * 之所以把契约收得这么窄，是因为分帧、重连、背压各自属于传输自己的问题；
 * 内核只处理已完整到达的消息，不做任何缓冲策略假设。
 */
export interface Transport {
  send(message: unknown): void;
  onMessage(handler: (message: unknown) => void): () => void;
  onClose?(handler: (reason?: string) => void): () => void;
  close?(): void;
}

export type { Transport as RpcTransport };
