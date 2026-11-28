import { ChannelClient, RpcPeer, type Event, type Transport } from "@vela/rpc";
import { ServiceAccess } from "#src/serviceAccess.js";

/**
 * VelaClient：渲染进程侧的组装根。
 *
 * 对齐 ZCode `packages/client/src/remoteServiceAccess.ts`：
 *
 * - **服务通过 `ProxyChannel.toService` 组装**，不是一长串 `call("project.list")`。
 *   调用方写 `services.projectService.add({ rootPath })`，
 *   拼错方法名是编译期错误，不是运行时 method not found。
 * - 频道名全部来自 `IProjectService.channelName` 这类 descriptor，
 *   不再出现字符串字面量。
 *
 * 与 ZCode 的差异只有传输：ZCode 用二进制通道，Vela 用 JSON-RPC 2.0
 * （见 `@vela/rpc` 的 `RpcVerbs`）。
 *
 * 权限提示**没有**反向请求通道：它是会话状态（`pendingInteractions`），
 * 随快照与 `state.updated` 到达。一次性请求在重连后就丢了，而审批条
 * 必须能从快照恢复。
 */
export class VelaClient {
  private readonly peer: RpcPeer;
  private readonly channelClient: ChannelClient;
  private readonly access: ServiceAccess;

  constructor(transport: Transport) {
    this.peer = new RpcPeer(transport, {
      onError: (error, context) => {
        console.error("[vela-client] rpc error", context.method ?? "(unknown)", error);
      },
    });
    this.channelClient = new ChannelClient(this.peer);
    this.access = new ServiceAccess(this.channelClient);
  }

  /** 全部服务：`client.services.projectService.list()`。 */
  get services(): ServiceAccess {
    return this.access;
  }

  /** 连接关闭（Host 进程死亡 / 传输断开）：UI 由此感知断线并切换到断线出口。 */
  readonly onDidClose: Event<void> = (listener) => this.peer.onDidClose(listener);

  dispose(): void {
    this.access.dispose();
    this.channelClient.dispose();
    this.peer.dispose();
  }
}
