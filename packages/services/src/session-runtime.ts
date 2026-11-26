import type {
  ConversationFrame,
  ConversationRow,
  ConversationRowOf,
  DeltaOp,
  ModelSelection,
  PendingInteraction,
  PermissionDecision,
  PermissionUpdate,
  SessionControl,
  SessionErrorInfo,
  SessionMetaState,
  StatePatch,
  WireConversationRow,
} from "@vela/shared";
import { PROTOCOL_LIMITS, createId, nowMs } from "@vela/shared";
import {
  PolicyPermissionBroker,
  ToolRegistry,
  defaultTools,
  registerMcpTools,
  runTurn,
  type ModelProvider,
  type PermissionRequest as RuntimePermissionRequest,
  type ReadFileStateMap,
} from "@vela/agent-core";
import type { McpPort } from "@vela/shared";
import { Emitter, type Event } from "@vela/rpc";
import type { SessionRepository } from "./session-repository.js";
import type { ProjectRepository } from "./project-repository.js";
import { SessionStateStore } from "./session-state.js";
import { buildSnapshotFrame, projectControl } from "./session-snapshot.js";
import {
  buildSystemPrompt,
  deriveTitle,
  isAbort,
  toChatHistory,
} from "./session-turn-input.js";
import { TurnProjection, type NewRowPartial, type TurnUsage } from "./session-turn-projection.js";

/**
 * 会话运行时：把"Agent 执行"翻译成"可订阅的行增量 + 会话状态"。
 *
 * 职责边界刻意收得很窄：
 * - 它拥有**正在运行**的 turn（AbortController、当前订阅者）与会话控制面。
 * - 它不拥有持久化（交给 SessionRepository），也不拥有协议（交给 rpc peer）。
 * - 它对前端的唯一输出是 ConversationFrame。
 *
 * 状态所有权（照 ZCode `product-projection.ts`）：
 * - 行：TurnProjection 写；
 * - `control` / `meta` / `usage` / `pendingInteractions`：本类写；
 * - 两者都通过同一个 `broadcastState` / 行写入通道推进 seq，客户端只认 seq。
 *
 * 权限请求是**状态**（`pendingInteractions`），不是 Host 反向 RPC 请求。
 * 一次性请求在重连后就丢了，而挂起交互必须能从快照恢复。
 */

export interface ConversationSubscriber {
  subscriptionId: string;
  sessionId: string;
  onFrame(frame: ConversationFrame): void;
}

interface ActiveTurn {
  abort: AbortController;
  turnId: string;
  projection: TurnProjection;
  stopping: boolean;
}

export interface SessionRuntimeDeps {
  sessions: SessionRepository;
  projects: ProjectRepository;
  createProvider(input: {
    providerId: string;
    modelId: string;
    baseUrl: string | null;
    apiKey: string | null;
    kind: string;
  }): ModelProvider;
  resolveProviderConfig(providerId: string): {
    baseUrl: string | null;
    apiKey: string | null;
    kind: string;
  } | null;
  /**
   * MCP 端口（可选）。
   *
   * runtime 只认得 `McpPort` 契约，不认识 SDK 与适配器 —— 装配层负责注入。
   * 每轮开始重新读取工具清单：服务器可能在运行期间增减工具
   * （`notifications/tools/list_changed`），缓存跨轮会让模型一直看不到新工具。
   */
  mcp?: McpPort;
}

export class SessionRuntime {
  private readonly emitters = new Map<string, Emitter<ConversationFrame>>();
  private readonly activeTurns = new Map<string, ActiveTurn>();
  /**
   * 挂起的权限交互与用量。interactionId 与 `pendingInteractions[].interactionId`
   * 一一对应；Map 的插入顺序即交互顺序，快照按此顺序下发。
   */
  private readonly state = new SessionStateStore();
  /**
   * 会话级"已读文件"状态。
   *
   * 必须跨 turn 持有：第 1 轮 Read 过的文件，第 2 轮 Edit 仍应算"读过"。
   * 按会话隔离 —— 另一个会话没有读过这个文件，不应继承编辑许可。
   */
  private readonly readFileStates = new Map<string, ReadFileStateMap>();
  private readonly permissionBroker: PolicyPermissionBroker;

  constructor(private readonly deps: SessionRuntimeDeps) {
    this.permissionBroker = new PolicyPermissionBroker(
      {
        request: (request, signal) => this.requestPermission(request, signal),
      },
      // 模式是会话状态而不是 broker 内部状态：每次裁决都读库里的当前值，
      // 用户在运行中切换模式也立即生效（与 ZCode 的 session mode 一致）。
      (sessionId) => this.deps.sessions.findById(sessionId)?.permissionMode ?? "build",
    );
  }

  /**
   * 订阅会话帧。返回退订函数（照 ZCode 的 `Event` 形制）。
   *
   * 第一个订阅者加入时会立即收到一帧全量 snapshot——客户端不必
   * "先拉一次再订阅"，消除了两者之间的竞态窗口。
   */
  onDidEmitFrame(sessionId: string): Event<ConversationFrame> {
    let emitter = this.emitters.get(sessionId);
    if (!emitter) {
      emitter = new Emitter<ConversationFrame>();
      this.emitters.set(sessionId, emitter);
    }
    const target = emitter;
    return (listener) => {
      const disposable = target.event(listener);
      // snapshot 在订阅**之后**投递：既要保证新订阅者立刻有数据，
      // 也要保证它不会错过 snapshot 与首帧 delta 之间的任何一条。
      const snapshot = this.buildSnapshot(sessionId);
      if (snapshot) listener(snapshot);
      return {
        dispose: () => {
          disposable.dispose();
          if (target.listenerCount() === 0) {
            this.emitters.delete(sessionId);
          }
        },
      };
    };
  }

  isRunning(sessionId: string): boolean {
    return this.activeTurns.has(sessionId);
  }

  /**
   * 发送前置校验。
   *
   * 必须在 `agent.send` 返回 ok **之前**同步执行：`send` 本身是 fire-and-forget
   * （否则界面要等整轮结束才拿得到响应），但"模型没配 / 会话忙 / 项目不存在"
   * 这类前置错误属于调用失败，必须让调用方立刻看到，否则用户点了发送毫无反应。
   */
  assertCanSend(sessionId: string): {
    session: NonNullable<ReturnType<SessionRepository["findById"]>>;
    project: NonNullable<ReturnType<ProjectRepository["findById"]>>;
    model: ModelSelection;
    providerConfig: { baseUrl: string | null; apiKey: string | null; kind: string };
  } {
    const session = this.deps.sessions.findById(sessionId);
    if (!session) throw new Error("session.not-found");
    if (this.activeTurns.has(sessionId)) throw new Error("session.busy");

    const project = this.deps.projects.findById(session.projectId);
    if (!project) throw new Error("project.not-found");

    const model = session.model;
    if (!model) throw new Error("session.model-not-configured");

    const providerConfig = this.deps.resolveProviderConfig(model.providerId);
    if (!providerConfig) throw new Error("provider.not-found");

    return { session, project, model, providerConfig };
  }

  /**
   * 发送用户输入并启动一轮执行。
   *
   * 立即写入用户行并返回，不等模型结束：界面必须马上显示用户说了什么，
   * 否则在慢模型下会显得"点了发送没反应"。之后的进展全部通过订阅推送。
   *
   * 前置条件由 `assertCanSend` 负责；这里重复检查一次是为了防止
   * 校验与调用之间被其他请求插入（并发下的 TOCTOU）。
   */
  async send(sessionId: string, text: string): Promise<void> {
    const prepared = this.assertCanSend(sessionId);
    const { session, project, model, providerConfig } = prepared;

    // 历史必须在写入本轮 userInput **之前**截取：`runTurn` 会自己追加
    // 当前输入，先写行再读历史会让同一条用户消息出现两次。
    const history = toChatHistory(this.deps.sessions.readRows(sessionId));

    const turnId = createId("evt");
    const abort = new AbortController();

    // 1) turn 边界行：ZCode 的 turnHeader 在 userInput 之前，state=running。
    const header = this.appendRow(sessionId, turnId, {
      kind: "turnHeader",
      origin: "userInput",
      state: "running",
      startedAt: nowMs(),
    }) as ConversationRowOf<"turnHeader">;

    // 2) 用户输入行：先落库再广播，保证"看到的"与"存下的"一致。
    this.appendRow(sessionId, turnId, { kind: "userInput", text });

    // 3) 自动标题（照 ZCode titleSource）：只覆盖 default，生成后置 generated。
    let meta: SessionMetaState = { title: session.title, titleSource: session.titleSource };
    if (session.titleSource === "default") {
      const nextTitle = deriveTitle(text);
      this.deps.sessions.setAutoTitle(sessionId, nextTitle);
      meta = { title: nextTitle, titleSource: "generated" };
    }

    this.deps.sessions.setPhase(sessionId, "running", null);

    const provider = this.deps.createProvider({
      providerId: model.providerId,
      modelId: model.modelId,
      baseUrl: providerConfig.baseUrl,
      apiKey: providerConfig.apiKey,
      kind: providerConfig.kind,
    });

    // 行投影独立于编排：runtime 只管事件，投影决定行怎么变。
    // 工具行缓存随投影 per-turn 持有，跨轮复用会让上一轮的行被本轮覆盖。
    const projection = new TurnProjection({
      append: (partial) => this.appendRow(sessionId, turnId, partial),
      update: (row, op) => this.updateRow(sessionId, row, op),
    });
    this.activeTurns.set(sessionId, { abort, turnId, projection, stopping: false });

    this.broadcastState(sessionId, { control: this.controlFor(sessionId), meta });

    let outcome: ConversationRowOf<"turnHeader">["state"] = "completedSuccess";
    let lastError: SessionErrorInfo | null = null;

    try {
      await runTurn({
        sessionId,
        turnId,
        rootPath: project.rootPath,
        systemPrompt: buildSystemPrompt(project.rootPath),
        history,
        userInput: text,
        provider,
        tools: this.buildToolRegistry(),
        permissions: this.permissionBroker,
        readFileState: this.readStateFor(sessionId),
        signal: abort.signal,
        events: projection,
      });

      // 收尾：把流式行标记为完成，避免 UI 一直显示"正在输入"。
      projection.settle("complete");
    } catch (error) {
      if (isAbort(error)) {
        // 用户停止：终态是 completedInterrupted，不是"失败"。
        outcome = "completedInterrupted";
        projection.settle("interrupted");
      } else {
        outcome = "failed";
        lastError = {
          code: "fault.turnFailed",
          message: error instanceof Error ? error.message : String(error),
          recoverable: true,
          at: nowMs(),
          source: "runtime",
        };
        // 错误进控制面（control.lastError），不再往时间线塞一条自造的 notice 行。
        projection.settle("failed");
      }
    } finally {
      this.finalizeTurn(sessionId, header.rowId, outcome, projection.currentUsage());
      this.activeTurns.delete(sessionId);
      this.resolvePendingPermissions(sessionId, "deny");
      this.permissionBroker.forgetSession(sessionId);
      this.recordUsage(sessionId, projection.currentUsage());
      // 行终态用 turnHeader 的闭集（failed），会话阶段用 phase 的闭集（error）：
      // 两者是同一事实的两个投影，但不能共用枚举 —— 阶段里没有 "failed"，
      // 行的状态里没有 "error"。
      this.deps.sessions.setPhase(
        sessionId,
        outcome === "failed" ? "error" : outcome,
        lastError,
      );
      this.broadcastState(sessionId, {
        control: this.controlFor(sessionId),
        usage: this.state.usageFor(sessionId),
      });
    }
  }

  cancel(sessionId: string): void {
    const active = this.activeTurns.get(sessionId);
    if (!active || active.stopping) {
      active?.abort.abort();
      return;
    }
    // 先进入 stopping 再 abort：UI 需要立刻看到"正在停止"，
    // 而不是等整轮收口后直接跳到终态。
    active.stopping = true;
    this.broadcastState(sessionId, { control: this.controlFor(sessionId) });
    active.abort.abort();
  }

  /**
   * 会话被删除后的运行时清理。
   *
   * 调用方必须先确认会话没有在跑（`isRunning`）：删除运行中的会话会让
   * 正在写入的行撞上外键约束，表现为一个只在删除时出现的偶发失败。
   */
  forgetSession(sessionId: string): void {
    this.cancel(sessionId);
    this.readFileStates.delete(sessionId);
    for (const entry of this.state.pendingEntriesFor(sessionId)) {
      this.state.deletePending(entry.interaction.interactionId);
      entry.resolve("deny");
    }
    this.state.deleteSession(sessionId);
    const emitter = this.emitters.get(sessionId);
    emitter?.dispose();
    this.emitters.delete(sessionId);
    this.permissionBroker.forgetSession(sessionId);
  }

  /**
   * 回应用户裁决。
   *
   * `sessionPermissionUpdates` 是"本会话始终允许"的协议表达（照 ZCode
   * `sessionPermissionUpdates`）：裁决仍是 `allow`，额外规则由 broker 记住。
   * 只有 allow 行为会生效 —— deny/ask 的会话规则属于策略层，当前没有消费方。
   */
  respondPermission(
    sessionId: string,
    interactionId: string,
    decision: PermissionDecision,
    sessionPermissionUpdates: readonly PermissionUpdate[] = [],
  ): void {
    const pending = this.state.getPending(interactionId);
    // 按会话校验：interactionId 全局唯一，但调用方仍必须证明它属于该会话，
    // 避免一个窗口代答另一个会话的授权请求。
    if (!pending || pending.sessionId !== sessionId) {
      throw new Error("permission.not-found");
    }

    const allowRules = sessionPermissionUpdates.flatMap((update) =>
      update.behavior === "allow" ? update.rules : [],
    );
    if (allowRules.length > 0) {
      this.permissionBroker.applySessionRules(pending.sessionId, allowRules);
    }
    pending.resolve(decision);
  }

  dispose(): void {
    for (const [, active] of this.activeTurns) active.abort.abort();
    this.activeTurns.clear();
    for (const emitter of this.emitters.values()) emitter.dispose();
    this.emitters.clear();
    this.readFileStates.clear();
    this.state.clear();
  }

  // -------------------------------------------------------------------------

  /**
   * 组装本轮工具表：内置工具 + 当前已连接的 MCP 工具。
   *
   * MCP 工具的重名会在注册期抛错（配置错误应当显式失败），而单个服务器
   * 断开时它的工具自然从清单里消失 —— 这正是"配置是权威来源"的表现。
   */
  private buildToolRegistry(): ToolRegistry {
    const registry = new ToolRegistry(defaultTools);
    if (this.deps.mcp) {
      registerMcpTools(registry, this.deps.mcp, this.deps.mcp.listTools());
    }
    return registry;
  }

  private readStateFor(sessionId: string): ReadFileStateMap {
    let state = this.readFileStates.get(sessionId);
    if (!state) {
      state = new Map();
      this.readFileStates.set(sessionId, state);
    }
    return state;
  }

  private recordUsage(sessionId: string, turnUsage: TurnUsage): void {
    this.state.recordUsage(sessionId, turnUsage);
  }

  private requestPermission(
    request: RuntimePermissionRequest,
    signal: AbortSignal,
  ): Promise<PermissionDecision> {
    return new Promise<PermissionDecision>((resolve) => {
      const settle = (decision: PermissionDecision): void => {
        this.state.deletePending(request.requestId);
        signal.removeEventListener("abort", onAbort);
        this.broadcastPendingInteractions(request.sessionId);
        resolve(decision);
      };
      const onAbort = (): void => settle("deny");
      signal.addEventListener("abort", onAbort, { once: true });

      // 先投影行的等待态，再登记交互：用户看到"正在等待授权"与审批条出现
      // 必须是同一时刻。对齐 ZCode `onPermissionRequested`：按 toolCallId
      // 找到工具行并置 `pendingApproval`，授权结束后由 ToolCallStarted
      // 推进到 running。
      const active = this.activeTurns.get(request.sessionId);
      active?.projection.markToolRowWaitingApproval(request.toolCallId);

      const interaction: PendingInteraction = {
        interactionId: request.requestId,
        kind: "permission",
        anchorRowId: active?.projection.toolRowId(request.toolCallId) ?? null,
        createdAt: nowMs(),
        payload: {
          kind: "permission",
          toolCallId: request.toolCallId,
          toolName: request.toolName,
          summary: request.reason,
          detail: request.input,
        },
      };

      this.state.addPending({
        sessionId: request.sessionId,
        interaction,
        resolve: settle,
      });
      this.broadcastPendingInteractions(request.sessionId);
    });
  }

  private broadcastPendingInteractions(sessionId: string): void {
    this.broadcastState(sessionId, {
      pendingInteractions: this.state.pendingInteractionsFor(sessionId),
    });
  }

  /**
   * 会话被中止/删除时撤销全部挂起交互。
   *
   * 不撤销的话，UI 审批条会一直挂着、输入框一直禁用，用户完全不知道
   * 轮次已经结束。撤销本身通过状态 patch 下发，不需要额外通知通道。
   */
  private resolvePendingPermissions(sessionId: string, decision: PermissionDecision): void {
    for (const entry of this.state.pendingEntriesFor(sessionId)) {
      this.state.deletePending(entry.interaction.interactionId);
      entry.resolve(decision);
    }
  }

  private appendRow(
    sessionId: string,
    turnId: string,
    partial: NewRowPartial,
  ): WireConversationRow {
    const rowId = this.deps.sessions.allocateRowId(sessionId);
    const row = {
      rowId,
      turnId,
      createdAt: nowMs(),
      ...partial,
    } as WireConversationRow;
    const seq = this.deps.sessions.appendRow(sessionId, row);
    this.broadcast(sessionId, seq, [{ op: "row.appended", row }]);
    return row;
  }

  private updateRow(sessionId: string, row: ConversationRow, op: DeltaOp): void {
    // 只有 wire 行会被写回存储；unreadable 占位行只存在于消费端。
    if (row.kind === "unreadable") return;
    const seq = this.deps.sessions.replaceRow(sessionId, row);
    this.broadcast(sessionId, seq, [op]);
  }

  private finalizeTurn(
    sessionId: string,
    rowId: number,
    state: ConversationRowOf<"turnHeader">["state"],
    usage: TurnUsage,
  ): void {
    const rows = this.deps.sessions.readRows(sessionId);
    const header = rows.find((row) => row.rowId === rowId);
    if (!header || header.kind !== "turnHeader") return;

    const next: ConversationRowOf<"turnHeader"> = {
      ...header,
      state,
      endedAt: nowMs(),
      ...(usage.outputTokens !== null ? { outputTokens: usage.outputTokens } : {}),
    };
    this.updateRow(sessionId, next, { op: "row.upserted", row: next });
  }

  /**
   * 控制面快照。
   *
   * `phase` 来自持久化状态；`canStop` / `stopState` / `stopTargetKind`
   * 来自运行中的 turn。`lastError` 每次从库里读 —— 它属于持久事实，
   * 不是本进程的临时变量（Host 重启后界面仍要能解释上一个错误）。
   */
  private controlFor(sessionId: string): SessionControl {
    const session = this.deps.sessions.findById(sessionId);
    const active = this.activeTurns.get(sessionId);
    return projectControl({
      session,
      active: active === undefined ? undefined : { stopping: active.stopping },
      lastError: this.deps.sessions.readLastError(sessionId),
    });
  }

  private buildSnapshot(sessionId: string): ConversationFrame | null {
    const session = this.deps.sessions.findById(sessionId);
    if (!session) return null;

    return buildSnapshotFrame({
      session,
      rows: this.deps.sessions.readRows(sessionId),
      seq: this.deps.sessions.currentSeq(sessionId),
      control: this.controlFor(sessionId),
      usage: this.state.usageFor(sessionId),
      pendingInteractions: this.state.pendingInteractionsFor(sessionId),
    });
  }

  /**
   * 广播状态补丁。
   *
   * 状态变化必须**推进 seq**：客户端只在 fromSeq === 本地 seq 时应用。
   * 曾经复用 currentSeq，导致每个状态转换都被判成断档并整轮 resync。
   *
   * `revision` 与 seq 同源：Vela 只有一条帧流，没有 ZCode 那种"帧序号 +
   * 状态版本"两条独立计数器，用一个单调序号同时表达两者不会产生歧义。
   */
  private broadcastState(sessionId: string, patch: StatePatch): void {
    // 会话可能已被删除（删除后到达的收尾 patch）：不对不存在的会话推进序号。
    if (!this.deps.sessions.findById(sessionId)) return;
    this.deps.sessions.bumpSeq(sessionId);
    const seq = this.deps.sessions.currentSeq(sessionId);
    this.broadcast(sessionId, seq, [
      { op: "state.updated", patch: { ...patch, revision: seq } },
    ]);
  }

  /**
   * 广播增量。
   *
   * 只有存在监听者时才构造并投递：`Emitter.listenerCount()` 为 0 时直接返回，
   * 避免"没人看也在算帧"的浪费（与 ZCode 的 `Emitter` 懒语义一致）。
   *
   * 帧大小上限照 ZCode `PROTOCOL_V4_LIMITS.maxFrameBytes`：超限帧直接丢弃，
   * 客户端靠 seq 断档 resync。绝不发送半截帧——那会让客户端解析失败，
   * 进而停在一个更糟的状态。
   */
  private broadcast(sessionId: string, seq: number, deltas: DeltaOp[]): void {
    const emitter = this.emitters.get(sessionId);
    if (!emitter || emitter.listenerCount() === 0) return;

    const frame: ConversationFrame = {
      subscriptionId: sessionId,
      fromSeq: seq - 1,
      toSeq: seq,
      payload: { kind: "deltas", deltas },
    };
    if (Buffer.byteLength(JSON.stringify(frame), "utf8") > PROTOCOL_LIMITS.maxFrameBytes) {
      return;
    }
    emitter.fire(frame);
  }
}

