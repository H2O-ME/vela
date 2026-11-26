/**
 * RPC 框架 —— 统一导出。
 *
 * 分层照 ZCode `packages/rpc/src/index.ts`：
 *
 * ┌──────────────────────────────────────────────────────────────┐
 * │ Layer 5: ProxyChannel 服务自动代理                            │
 * │   fromService(service) ↔ toService(channel)                  │
 * ├──────────────────────────────────────────────────────────────┤
 * │ Layer 3: ChannelServer / ChannelClient                        │
 * │   固定动词表 + (channelName, command) 载荷                     │
 * ├──────────────────────────────────────────────────────────────┤
 * │ Layer 2: RpcPeer —— JSON-RPC 2.0 信封                        │
 * │   Vela 的产品要求：显式 jsonrpc:"2.0"                        │
 * ├──────────────────────────────────────────────────────────────┤
 * │ Layer 1: Transport —— 一条消息原样送达对端                    │
 * │   MessagePort（本地）/ 进程内队列 / WebSocket（未来）          │
 * ├──────────────────────────────────────────────────────────────┤
 * │ Layer 0: 基础设施                                             │
 * │   Event / Emitter / Disposable / CancellationToken          │
 * └──────────────────────────────────────────────────────────────┘
 */

// Layer 0: 基础设施
export {
  type IDisposable,
  toDisposable,
  DisposableStore,
  // Event 是 interface + namespace 合并：导出值之后 `Event.None` 等工具才可用。
  Event,
  Emitter,
  Relay,
  EventMultiplexer,
  type CancellationToken,
  CancellationTokenSource,
  toAbortSignal,
} from "./foundation.js";

// Layer 1: 传输
export { type Transport, type Transport as RpcTransport } from "./transport.js";
export {
  createMessagePortTransport,
  createLoopbackPair,
  type MessagePortLike,
} from "./transports.js";

// Layer 2: JSON-RPC 信封
export {
  RpcPeer,
  type MethodHandler,
  type NotificationHandler,
  type RpcServerOptions,
} from "./peer.js";

// Layer 3: Channel RPC
export {
  type IChannel,
  type IServerChannel,
  type IChannelServer,
  type IChannelClient,
  type CallRequest,
  type ListenRequest,
  type EventEnvelope,
  RpcVerbs,
  type RpcVerb,
} from "./channels.shared.js";
export { ChannelServer } from "./channel-server.js";
export { ChannelClient } from "./channel-client.js";

// Layer 5: 服务代理
export { ProxyChannel } from "./proxy-channel.js";
