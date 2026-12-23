import {
  webFetchRuleSubjects,
  type ExternalReadScope,
  type PermissionDecision,
  type PermissionRuleValue,
  type SessionPermissionMode,
} from "@vela/shared";
import type { ToolSideEffect } from "./tool.js";
import { isDangerousGuardedCommand, readBashCommand } from "./guarded-command.js";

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
  /** 本轮 turn id（子代理包装器拿它当 `origin.childTurnId`，ZCode 同字段）。 */
  turnId?: string;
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
  /**
   * guarded 危险命令的「单次批准」标记：只提供允许一次/拒绝，
   * 不生成会话或持久化允许规则（照 ZCode user-once 约束）。
   */
  singleApproval?: boolean;
  externalRead?: ExternalReadScope;
  /**
   * 子代理来源（逐字照 ZCode `PermissionBrokerRequest.origin`）。
   *
   * 由 `createSubagentInteractionBroker` 在 child 的 broker 链上写入；
   * `sessionId` 同时被改写成父会话（ZCode 同做法：请求对外路由到父 session，
   * origin 保留 child 归属）。父会话的 UI 据此标出来源。
   */
  origin?: {
    kind: "subagent";
    agentId: string;
    agentType: string;
    childSessionId: string;
    childTurnId?: string;
    description?: string;
    parentSessionId: string;
    parentToolCallId?: string;
    parentTurnId?: string;
  };
}

export interface PermissionBroker {
  request(
    request: PermissionRequest,
    signal: AbortSignal,
  ): Promise<PermissionDecision>;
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
/**
 * 会话级 allow 规则（照 ZCode `PermissionRuleValue` 的会话记忆子集）。
 * ruleContent 缺省 = 整个工具都允许；有值时按工具的 scope 前缀匹配
 * （Bash = 命令前缀），让"Bash:npm 始终允许"不会连 `rm -rf` 一起放行。
 */
export type SessionAllowRule = PermissionRuleValue;

export class PolicyPermissionBroker implements PermissionBroker {
  private readonly sessionRules = new Map<string, SessionAllowRule[]>();
  private readonly delegate: PermissionBroker;
  private readonly resolveMode:
    | ((sessionId: string) => SessionPermissionMode)
    | undefined;

  constructor(
    delegate: PermissionBroker,
    resolveMode?: (sessionId: string) => SessionPermissionMode,
  ) {
    this.delegate = delegate;
    this.resolveMode = resolveMode;
  }

  async request(
    request: PermissionRequest,
    signal: AbortSignal,
  ): Promise<PermissionDecision> {
    // 模式只看 session 的当前值：切换后立即生效，不需要重建 broker。
    const mode = this.resolveMode?.(request.sessionId) ?? "build";
    if (mode === "guarded") {
      // ZCode guarded = YOLO 基础策略 + 明确危险命令单次批准，而不是所有
      // execute 都询问；子代理经父会话 broker 走同一模式。危险命令不能被
      // 先前记住的会话规则绕过（ZCode user-once 约束）。
      if (
        request.toolName === "Bash" &&
        request.sideEffect === "execute" &&
        isDangerousGuardedCommand(readBashCommand(request.input))
      ) {
        return this.delegate.request({ ...request, singleApproval: true }, signal);
      }
      return "allow";
    }
    if (this.hasMatchingSessionRule(request)) return "allow";
    if (mode === "yolo") return "allow";

    // 项目外只读与其他工具走同一模式轴：完全访问（yolo）/guarded 基础策略
    // 自动放行，build 交给审批流程，由 Host 生成一次性 ExternalReadScope 选项。
    return this.delegate.request(request, signal);
  }

  /**
   * 应用会话级授权规则。
   *
   * 只接受 allow 规则的调用方（runtime）负责筛选 behavior；这里不做二次判断，
   * 因为"哪些规则能落到会话"是协议层的决定，broker 只负责存储与命中。
   */
  applySessionRules(
    sessionId: string,
    rules: readonly PermissionRuleValue[],
  ): void {
    // 去重（ZCode `dedupePermissionRules`）：同一会话多次选「本会话始终允许」
    // 不应堆重复规则；键 = toolName + ruleContent。
    const existing = new Set(
      (this.sessionRules.get(sessionId) ?? []).map(
        (rule) => JSON.stringify([rule.toolName, rule.ruleContent, rule.match]),
      ),
    );
    const next = [...(this.sessionRules.get(sessionId) ?? [])];
    for (const rule of rules) {
      const key = JSON.stringify([rule.toolName, rule.ruleContent, rule.match]);
      if (existing.has(key)) continue;
      existing.add(key);
      next.push({ ...rule });
    }
    this.sessionRules.set(sessionId, next);
  }

  forgetSession(sessionId: string): void {
    this.sessionRules.delete(sessionId);
  }

  private hasMatchingSessionRule(request: PermissionRequest): boolean {
    const rules = this.sessionRules.get(request.sessionId);
    return rules !== undefined && hasMatchingSessionRuleFor(rules, request);
  }
}

/**
 * 请求的规则 scope：取第一个可识别的字符串入参（ZCode
 * `PROJECT_RULE_INPUT_KEYS` 同键集）；Bash 是命令，文件工具是路径，
 * 搜索是 pattern，WebFetch 是 url。没有可识别键则无 scope。
 */
const RULE_SCOPE_KEYS = [
  "command",
  "file_path",
  "path",
  "pattern",
  "url",
] as const;

export function permissionRuleScope(request: PermissionRequest): string | null {
  const input = request.input;
  if (typeof input !== "object" || input === null) return null;
  const record = input as Record<string, unknown>;
  // 修复依据：ZCode `ruleSubjects()` 对 WebFetch 特判走 `webFetchRuleSubjects`
  // （域名主体），其余工具才读命令/路径/pattern。此前 Vela 记原始 url，导致
  // 同一站点不同路径反复弹审批，与审批选项生成的粒度也不一致。
  if (request.toolName === "WebFetch") {
    return typeof record.url === "string" ? webFetchRuleSubjects(record.url)[0] ?? null : null;
  }
  const keys = request.toolName === "Bash" ? ["command"]
    : ["Read", "Write", "Edit"].includes(request.toolName) ? ["file_path"] : RULE_SCOPE_KEYS;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return null;
}

/**
 * 规则内容匹配（照 ZCode `matchesRuleContent`）：
 * - 尾部 `:*` → 词边界前缀（`npm` 覆盖 `npm run …`，不覆盖 `npm-test`）；
 * - 含 `*` → 通配（`*.example.com` 这类模式）；
 * - 否则全等。
 */
function matchesRuleContent(subject: string, ruleContent: string): boolean {
  if (ruleContent.endsWith(":*")) {
    const prefix = ruleContent.slice(0, -2);
    return (
      subject === prefix ||
      subject.startsWith(`${prefix} `) ||
      subject.startsWith(`${prefix}\t`)
    );
  }
  if (ruleContent.includes("*"))
    return wildcardToRegExp(ruleContent).test(subject);
  // Bash 首词规则（`npm`）等价于 ZCode 的词边界前缀：整词相等，或后面跟
  // 空格 / tab（`npm run` 命中、`npm-test` 不命中）。文件路径等其它 scope
  // 仍走全等。
  if (subject.startsWith(ruleContent)) {
    const rest = subject.slice(ruleContent.length);
    return rest === "" || rest.startsWith(" ") || rest.startsWith("\t");
  }
  return false;
}

/** 照 ZCode `wildcardToRegExp`：`*` → `.*`，其余元字符转义。 */
function wildcardToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${escaped}$`);
}

/**
 * 子代理交互代理 broker（逐字照 ZCode
 * `runtime/helpers/subagent-interaction-broker.ts`）。
 *
 * 为什么在 broker 层而不是在会话状态层做改写：ZCode 的原注释写明了理由——
 * 子 agent 的 permission 请求需要父会话的 UI 响应，因此**对外路由到父 session**，
 * 同时 `origin` 保留 child 归属，便于 UI 与日志识别来源。
 *
 * 两条与 ZCode 一致的不变量：
 * - `sessionId` 由**外层**（离客户端更近的一层）最后改写，任意深度最终都落到
 *   根会话；本实现同样无条件改写为本层的 `parentSessionId`；
 * - `origin` 反过来保留**内层**已有值（`request.origin ?? build(...)`），
 *   归属永远是真正发起请求的那个子代理，不会被外层覆盖成中间层。
 */
export interface SubagentInteractionOriginContext {
  agentId: string;
  agentType: string;
  childSessionId: string;
  description?: string;
  parentSessionId: string;
  parentToolCallId?: string;
  parentTurnId?: string;
}

/** ZCode `buildSubagentInteractionOrigin` 同形状（childTurnId 由本层轮次给出）。 */
export function createSubagentInteractionBroker(
  parentBroker: PermissionBroker,
  context: SubagentInteractionOriginContext,
): PermissionBroker {
  return {
    request(request, signal) {
      return parentBroker.request(
        {
          ...request,
          sessionId: context.parentSessionId,
          origin: request.origin ?? {
            kind: "subagent",
            agentId: context.agentId,
            agentType: context.agentType,
            childSessionId: context.childSessionId,
            // 内层已有 origin 时保留（上面 `??` 分支），归属永远是真正发起者。
            ...(request.turnId !== undefined
              ? { childTurnId: request.turnId }
              : {}),
            ...(context.description !== undefined
              ? { description: context.description }
              : {}),
            parentSessionId: context.parentSessionId,
            ...(context.parentToolCallId !== undefined
              ? { parentToolCallId: context.parentToolCallId }
              : {}),
            ...(context.parentTurnId !== undefined
              ? { parentTurnId: context.parentTurnId }
              : {}),
          },
        },
        signal,
      );
    },
  };
}

function hasMatchingSessionRuleFor(
  rules: readonly SessionAllowRule[],
  request: PermissionRequest,
): boolean {
  return rules.some((rule) => {
    // Edit 规则命中 Write：两者写同一批文件，分开声明只会让用户重复确认
    // （ZCode `matchesRuleToolName` 同规则）。
    const toolMatched =
      rule.toolName === request.toolName ||
      (request.toolName === "Write" && rule.toolName === "Edit");
    if (!toolMatched) return false;
    // 无内容的规则 = 整个工具；有内容的规则按上面三段式匹配（无 scope 不命中）。
    if (rule.ruleContent === undefined) return true;
    const scope = permissionRuleScope(request);
    if (scope === null) return false;
    if (rule.match === "exact") return scope === rule.ruleContent;
    return matchesRuleContent(scope, rule.ruleContent);
  });
}
