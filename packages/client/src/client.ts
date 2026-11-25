import { ChannelClient, RpcPeer, type Transport } from "@vela/rpc";
import { permissionRequestSchema, type PermissionRequest } from "@vela/shared";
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
 */
export class VelaClient {
  private readonly peer: RpcPeer;
  private readonly channelClient: ChannelClient;
  private readonly access: ServiceAccess;
  private readonly unsubscribers: Array<() => void> = [];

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

  /**
   * 反向请求：Host 请求用户裁决权限。
   *
   * 这是双向 RPC 的用途——不是"客户端只有一个 call 出口"，
   * 而是两侧都可能发起请求。Host 侧对应 `peer.call("permission.request")`。
   */
  onPermissionRequest(handler: (request: PermissionRequest) => void): () => void {
    return this.peer.onNotification("permission.request", (params) => {
      // 坏帧不应该让整个订阅崩溃，因此解析失败只丢弃，不抛出。
      const parsed = permissionRequestSchema.safeParse(params);
      if (!parsed.success) return;
      handler(parsed.data);
    });
  }

  dispose(): void {
    for (const off of this.unsubscribers) off();
    this.unsubscribers.length = 0;
    this.access.dispose();
    this.channelClient.dispose();
    this.peer.dispose();
  }
}

export type { PermissionRequest };
