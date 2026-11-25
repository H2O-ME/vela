import type { PermissionDecision } from "@vela/shared";
import type { ToolSideEffect } from "./tool.js";

/**
 * 权限裁决端口。
 *
 * Agent loop 不自己决定"能不能做"，只负责把请求交给 broker 并等待裁决。
 * 这样桌面 UI、自动化、无头运行可以注入不同的 broker，而 loop 完全不变。
 * 对齐 ZCode 的 `PermissionBrokerPort`：同样是"请求 → promise<裁决>"的单方法契约。
 *
 * 注意这里**不**复用 `@vela/shared` 的 `PermissionRequest`：那个是协议层形状
 * （带 createdAt 等传输字段），而这里是运行时形状。两者刻意分开——
 * 协议演进（例如加 UI 提示字段）不应该强迫 Agent 内部跟着改。
 */
export interface PermissionRequest {
  requestId: string;
  sessionId: string;
  toolCallId: string;
  toolName: string;
  sideEffect: ToolSideEffect;
  input: unknown;
  reason: string;
}

export interface PermissionBroker {
  request(request: PermissionRequest, signal: AbortSignal): Promise<PermissionDecision>;
}

/**
 * 默认 broker：拒绝一切需要授权的调用。
 *
 * 这是刻意的安全默认值 —— 忘记注入 broker 时应当"什么都不发生"，
 * 而不是"什么都被允许"。ZCode 的 DenyPermissionBroker 出于同样理由存在。
 */
export class DenyAllPermissionBroker implements PermissionBroker {
  async request(request: PermissionRequest): Promise<PermissionDecision> {
    return "deny";
  }
}

/**
 * 策略 broker：按工具副作用自动裁决，仅对 write/execute 请求用户。
 *
 * "allow_session" 会在本会话内记住同一工具名，避免每次写文件都弹窗；
 * 记忆范围是 session + toolName，不跨会话、不跨工具。
 */
export class PolicyPermissionBroker implements PermissionBroker {
  private readonly sessionAllowlist = new Set<string>();
  private readonly delegate: PermissionBroker;

  constructor(delegate: PermissionBroker) {
    this.delegate = delegate;
  }

  async request(request: PermissionRequest, signal: AbortSignal): Promise<PermissionDecision> {
    if (request.sideEffect === "none" || request.sideEffect === "read") return "allow";

    const key = `${request.sessionId}:${request.toolName}`;
    if (this.sessionAllowlist.has(key)) return "allow";

    const decision = await this.delegate.request(request, signal);
    if (decision === "allow_session") {
      this.sessionAllowlist.add(key);
      return "allow";
    }
    return decision;
  }

  forgetSession(sessionId: string): void {
    for (const key of [...this.sessionAllowlist]) {
      if (key.startsWith(`${sessionId}:`)) this.sessionAllowlist.delete(key);
    }
  }
}
