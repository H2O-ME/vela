import type {
  PermissionDecision,
  PermissionRuleValue,
  SessionPermissionMode,
} from "@vela/shared";
import type { ToolSideEffect } from "./tool.js";

/**
 * 权限裁决端口。
 *
 * Agent loop 不自己决定"能不能做"，只负责把请求交给 broker 并等待裁决。
 * 这样桌面 UI、自动化、无头运行可以注入不同的 broker，而 loop 完全不变。
 * 对齐 ZCode 的 `PermissionBrokerPort`：同样是"请求 → promise<裁决>"的单方法契约。
 *
 * 注意这里**不**复用 `@vela/shared` 的 `permissionRequestPayloadSchema`：那个是
 * 协议层形状（挂进 `pendingInteractions` 的载荷），而这里是运行时形状。
 * 两者刻意分开——协议演进（例如加 UI 提示字段）不应该强迫 Agent 内部跟着改。
 */
export interface PermissionRequest {
  requestId: string;
  sessionId: string;
  toolCallId: string;
  toolName: string;
  sideEffect: ToolSideEffect;
  /**
   * 工具声明的授权需求（来自 `AgentTool.needsApproval`）。
   *
   * broker 必须读它，而不是自己从 sideEffect 推断 —— 判断只允许存在一处。
   * 对齐 ZCode 的 `ResolvedPermissionCapability.needsApproval`：由权限服务
   * 统一解析后向下传递，各 broker 实现不再重复推导。
   */
  needsApproval: boolean;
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
 * 策略 broker：在委托裁决之上增加"本会话记住"语义。
 *
 * 注意它**不**再决定"要不要询问"——那个判断已经上移到 `dispatchToolCall`
 * （依据 `tool.needsApproval`）。这里只处理"已经决定要问，那么问过之后
 * 还要不要再问"。
 *
 * 会话授权的表达方式照 ZCode：用户选"本会话始终允许"时，协议发的是
 * `decision: "allow"` + `sessionPermissionUpdates`（`addRules` 行为 allow），
 * 由 `applySessionRules` 记在本对象的 sessionAllowlist 里。
 * 记忆范围是 session + toolName，不跨会话、不跨工具。
 *
 * 权限模式对应 ZCode 权限轴三档（`build` / `guarded` / `yolo`）。Vela 没有
 * 完整的规则引擎，`guarded` 的"有风险"按工具副作用取 `execute`：文件写入
 * 自动放行，命令执行仍询问（见 AGENTS 已知偏离第 1 条）。
 */
export class PolicyPermissionBroker implements PermissionBroker {
  private readonly sessionAllowlist = new Set<string>();
  private readonly delegate: PermissionBroker;
  private readonly resolveMode: ((sessionId: string) => SessionPermissionMode) | undefined;

  constructor(
    delegate: PermissionBroker,
    resolveMode?: (sessionId: string) => SessionPermissionMode,
  ) {
    this.delegate = delegate;
    this.resolveMode = resolveMode;
  }

  async request(request: PermissionRequest, signal: AbortSignal): Promise<PermissionDecision> {
    if (this.sessionAllowlist.has(allowKey(request.sessionId, request.toolName))) return "allow";

    // 模式只看 session 的当前值：切换后立即生效，不需要重建 broker。
    const mode = this.resolveMode?.(request.sessionId) ?? "build";
    if (mode === "yolo") return "allow";
    if (mode === "guarded" && request.sideEffect === "write") return "allow";

    return this.delegate.request(request, signal);
  }

  /**
   * 应用会话级授权规则。
   *
   * 只接受 allow 规则的调用方（runtime）负责筛选 behavior；这里不做二次判断，
   * 因为"哪些规则能落到会话"是协议层的决定，broker 只负责存储与命中。
   */
  applySessionRules(sessionId: string, rules: readonly PermissionRuleValue[]): void {
    for (const rule of rules) {
      this.sessionAllowlist.add(allowKey(sessionId, rule.toolName));
    }
  }

  forgetSession(sessionId: string): void {
    for (const key of [...this.sessionAllowlist]) {
      if (key.startsWith(sessionId + ":")) this.sessionAllowlist.delete(key);
    }
  }
}

function allowKey(sessionId: string, toolName: string): string {
  return sessionId + ":" + toolName;
}
