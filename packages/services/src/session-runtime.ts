import type {
  AgentSendResult,
  ChatAttachmentRef,
  ConversationFrame,
  ConversationRowOf,
  GoalAction,
  GoalResult,
  InputRouting,
  PermissionDecision,
  PermissionUpdate,
  QueueItem,
  RequestedDelivery,
  SessionControl,
  SessionErrorInfo,
  SessionMetaState,
  TodoItem,
} from "@vela/shared";
import {
  createId,
  formatGoalContinuationPrompt,
  isAuxiliarySessionKind,
  nowMs,
  parseGoalCommandText,
  type Session,
  type WireConversationRow,
} from "@vela/shared";
import {
  SessionAgentListingAnnouncer,
  SessionSkillsAnnouncer,
} from "./session-skills-announcer.js";
import {
  createSubagentInteractionBroker,
  PolicyPermissionBroker,
  runTurn,
  type PermissionBroker,
  type ReadFileStateMap,
} from "@vela/agent-core";
import type { Event } from "@vela/rpc";
import { SessionStateStore } from "./session-state.js";
import {
  ensureReadState,
  projectControl,
  projectInputRouting,
  projectPermissionWaitMs,
} from "./session-snapshot.js";
import { SessionFramePublisher } from "./session-frame-publisher.js";
import { SessionInputQueue } from "./session-input-queue.js";
import { SessionPermissionCoordinator } from "./session-permission-coordinator.js";
import { assertCanSend } from "./session-send-guard.js";
import { SessionCompactor } from "./session-compactor.js";
import { SessionFileChangeService } from "./session-file-change-service.js";
import { classifyModelError } from "./model-error-classify.js";
import { createServiceLogger } from "./service-logger.js";
import {
  buildSystemPrompt,
  buildUserMessageContent,
  UnavailableAttachmentError,
  deriveTitle,
  isAbort,
  hydrateChatHistory,
} from "./session-turn-input.js";
import { TurnProjection } from "./session-turn-projection.js";
import { SessionSubagentProjection } from "./session-subagent-projection.js";
import { SessionBackgroundBash } from "./agent/session-background-bash.js";
import { finalizeTurnRow } from "./session-turn-finalize.js";
import {
  buildToolRegistry,
  createToolTableRefresher,
  createTurnToolPolicy,
} from "./session-tool-table.js";
import {
  type SessionRuntimeDeps as SessionRuntimeDepsContract,
  type StartTurnOptions,
} from "./session-runtime-deps.js";
import {
  BACKGROUND_RESULT_ORIGIN,
  SessionBackgroundNotifications,
} from "./session-background-notifications.js";
import { SessionGoalManager } from "./session-goal.js";
import {
  expandCustomCommandPrompt,
  isReservedCommandName,
  parseSlashInvocation,
  resolveBuiltinPromptCommand,
} from "./slash-commands.js";
import { loadCustomCommand } from "./custom-commands.js";

/**
 * 会话运行时：把"Agent 执行"翻译成"可订阅的行增量 + 会话状态"。
 *
 * 职责边界：拥有运行中的 turn（AbortController）与控制面；不拥有持久化
 * （SessionRepository）、协议（rpc peer）或队列状态机（SessionInputQueue）。
 * 对前端的唯一输出是 ConversationFrame。
 *
 * 状态所有权（照 ZCode `product-projection.ts`）：行由 TurnProjection 写；
 * `control` / `meta` / `usage` / `pendingInteractions` / `queue` 由本类写；
 * 两者走同一个帧通道推进 seq，客户端只认 seq。
 *
 * 权限请求是**状态**（`pendingInteractions`），不是 Host 反向 RPC 请求：一次性
 * 请求重连后就丢了，挂起交互必须能从快照恢复（输入队列同 queue 段语义）。
 */

interface ActiveTurn {
  abort: AbortController;
  turnId: string;
  projection: TurnProjection;
  stopping: boolean;
  /** 本轮跑动起点（与 turnHeader.startedAt 同源、同一时刻落账；control.runningStartedAt 直读此值）。 */
  startedAtMs: number;
  /** 已结束的权限等待累计；ZCode `activeMs` 排除这段等待。 */
  permissionWaitMs: number;
  /** 当前正在等待权限的起点；null = 没有挂起审批。 */
  permissionWaitStartedAt: number | null;
  /**
   * 本轮所属目标（仅 goal 续跑轮有值；普通用户轮为 null）。
   * 轮开始记跑动起点、轮尾记账都只认这个身份，中途被 replace 时不落错账。
   */
  goalTargetId: string | null;
  /** 本轮跑动起点（goal 记账的用时基准；普通轮不用）。 */
  goalStartedAtMs: number | null;
}

export interface SessionRuntimeDeps extends SessionRuntimeDepsContract {}

export class SessionRuntime {
  /**
   * 帧通道（帧构造、seq 推进、订阅分发）独立成类；runtime 只提供快照里的
   * 控制面 / 用量 / 挂起交互——那是它拥有的状态。
   */
  private readonly frames: SessionFramePublisher;
  private readonly activeTurns = new Map<string, ActiveTurn>();
  private readonly manualCompactions = new Map<string, AbortController>();
  private readonly pendingWork = new Set<Promise<unknown>>();
  private closing = false;
  /**
   * 挂起的权限交互与用量。interactionId 与 `pendingInteractions[].interactionId`
   * 一一对应；Map 的插入顺序即交互顺序，快照按此顺序下发。
   */
  private readonly state = new SessionStateStore();
  readonly onApprovalInbox = this.state.onApprovalInbox;
  /**
   * 会话级"已读文件"状态：跨 turn 持有（第 1 轮 Read 过，第 2 轮 Edit 仍算
   * "读过"）；按会话隔离，另一个会话不继承。
   */
  private readonly readFileStates = new Map<string, ReadFileStateMap>();
  /** 会话任务清单（TodoWrite 整体替换；Host 内存态，随快照下发）。 */
  private readonly todosBySession = new Map<string, TodoItem[]>();
  /** 统一 logger（AGENTS.md「日志」节；不再直接 console.*）。 */
  private readonly logger = createServiceLogger("vela-session");
  /** Host 管理的持久输入队列；AgentService 直接调用。 */
  readonly queue: SessionInputQueue;
  private readonly permissionBroker: PolicyPermissionBroker;
  /** 挂起审批状态机（拆分原因见 session-permission-coordinator.ts 文件头）。 */
  private readonly permissions: SessionPermissionCoordinator;
  /** 文件变更明细 / 撤销（实现见 session-file-change-service.ts）。 */
  private readonly fileChangeService: SessionFileChangeService;
  /** 自动上下文压缩（拆分原因见 session-compactor.ts 文件头）。 */
  private readonly compactor: SessionCompactor;
  /** 技能清单公告（拆分原因见 session-skills-announcer.ts 文件头）。 */
  private readonly skillsAnnouncer: SessionSkillsAnnouncer;
  /** Agent 类型清单公告（ZCode `subagent/listing.ts` 的调用侧）。 */
  private readonly agentListingAnnouncer: SessionAgentListingAnnouncer;
  /** 后台任务通知队列（排队/投递规则见 session-background-notifications.ts）。 */
  private readonly backgroundNotifications = new SessionBackgroundNotifications(
    (sessionId, text) =>
      this.launchTurn(sessionId, text, undefined, {
        origin: BACKGROUND_RESULT_ORIGIN,
      }),
  );
  /**
   * 子智能体运行态投影（ZCode `materializeSubagentProjection` 同职责）。
   *
   * 与 `subagent` 行分工：行是 append-only 事实（随历史折叠），投影是"现在
   * 有几个在跑"——composer 状态胶囊与右侧 tab 回收读它。构造必须在 frames
   * 之后（它要经 frames 广播 `state.updated`）。
   */
  readonly subagents: SessionSubagentProjection;
  readonly backgroundBash: SessionBackgroundBash;
  /**
   * 会话目标编排（`/goal` 状态机，见 session-goal.ts 文件头）。
   * 构造在 frames 之后：onGoalChanged 要经 frames 广播 `goal` 键。
   */
  private readonly goals: SessionGoalManager;

  constructor(private readonly deps: SessionRuntimeDeps) {
    this.queue = new SessionInputQueue({
      store: deps.sessions.queuedInputs,
      isRunning: (sessionId) => this.activeTurns.has(sessionId),
      cancel: (sessionId) => this.abortCurrentTurn(sessionId),
      startTurn: (sessionId, item) => this.startQueuedTurn(sessionId, item),
      // 队列变化立刻广播（ZCode onChange 同语义）：面板增删/重排不能等下一帧。
      onChange: (sessionId) =>
        this.frames.broadcastState(sessionId, {
          queue: this.queue.stateFor(sessionId),
        }),
    });
    this.frames = new SessionFramePublisher({
      sessions: deps.sessions,
      snapshotInput: (sessionId) => ({
        control: this.controlFor(sessionId),
        usage: this.compactor.usageFor(sessionId),
        pendingInteractions: this.state.pendingInteractionsFor(sessionId),
        inputRouting: projectInputRouting(this.activeTurns.has(sessionId)),
        queue: this.queue.stateFor(sessionId),
        todos: this.todosBySession.get(sessionId) ?? [],
        subagents: this.subagents.stateFor(sessionId),
        backgroundWorks: this.backgroundBash.stateFor(sessionId),
        // goal 直读仓储：它是持久事实而非运行时投影，重启后快照自然恢复。
        goal: this.deps.sessions.goals.read(sessionId),
      }),
    });
    // 投影要经 frames 广播 state.updated，构造顺序必须在 frames 之后。
    this.subagents = new SessionSubagentProjection(this.frames);
    this.backgroundBash = new SessionBackgroundBash(this.frames, (sessionId, text) => {
      if (!this.closing && this.hasSession(sessionId)) this.enqueueBackgroundResult(sessionId, text);
    });
    this.hydrateSubagentProjection();
    // 公告钩子依赖 frames（落行），必须排在它之后构造。
    this.skillsAnnouncer = new SessionSkillsAnnouncer(
      deps.skills?.announcerFactory,
      this.frames,
    );
    this.agentListingAnnouncer = new SessionAgentListingAnnouncer(
      deps.subagent?.announcerFactory,
      this.logger,
      this.frames,
    );
    this.permissions = new SessionPermissionCoordinator({
      state: this.state,
      frames: this.frames,
      activeTurn: (sessionId) => this.activeTurns.get(sessionId),
      applySessionRules: (sessionId, rules) =>
        this.permissionBroker.applySessionRules(sessionId, rules),
    });
    this.fileChangeService = new SessionFileChangeService(
      this.deps.sessions,
      this.deps.projects,
      this.frames,
    );
    this.compactor = new SessionCompactor(
      this.deps.sessions,
      this.frames,
      (input) => this.deps.createProvider(input),
      this.deps.attachmentReader,
      this.deps.resolveContextWindow,
      this.deps.resolveMaxOutputTokens,
      this.deps.microcompactPolicy,
      this.state,
      this.deps.resolveModelLimits,
    );
    this.goals = new SessionGoalManager({
      sessions: deps.sessions,
      isRunning: (sessionId) => this.activeTurns.has(sessionId),
      abortTurn: (sessionId) => this.abortCurrentTurn(sessionId),
      launchContinuation: (sessionId, modelInput, goalTargetId, displayText) => {
        assertCanSend(this.deps, this.activeTurns, sessionId);
        // 首轮与后续续跑分流：首轮保存用户原文，后续续跑只向模型交付内部提示。
        const origin = displayText ? "userInput" as const : "goalContinuation" as const;
        if (displayText) {
          this.launchTurn(sessionId, displayText, undefined, { goalTargetId, modelInput, origin });
        } else {
          this.launchTurn(sessionId, "", undefined, { goalTargetId, modelInput, origin });
        }
      },
      resolveVerifierProvider: (sessionId) => this.resolveSessionProvider(sessionId),
      hydrateHistory: async (sessionId) => {
        const rows = deps.sessions.readRows(sessionId);
        return hydrateChatHistory(rows, deps.attachmentReader);
      },
      onGoalChanged: (sessionId, goal) => {
        this.frames.broadcastState(sessionId, { goal });
      },
    });
    this.permissionBroker = new PolicyPermissionBroker(
      {
        request: (request, signal) => this.permissions.request(request, signal),
      },
      // 模式是会话状态而不是 broker 内部状态：每次裁决都读库里的当前值，
      // 用户在运行中切换模式也立即生效（与 ZCode 的 session mode 一致）。
      (sessionId) =>
        this.deps.sessions.findById(sessionId)?.permissionMode ?? "build",
    );
  }

  /**
   * 订阅会话帧。返回退订函数（照 ZCode 的 `Event` 形制）。
   */
  onDidEmitFrame(sessionId: string): Event<ConversationFrame> {
    return this.frames.onDidEmitFrame(sessionId);
  }

  isRunning(sessionId: string): boolean {
    return this.activeTurns.has(sessionId) || this.manualCompactions.has(sessionId) || this.fileChangeService.isRewinding(sessionId);
  }

  hasActiveWork(sessionId: string): boolean {
    return this.isRunning(sessionId) || this.subagents.hasRunning(sessionId) || this.backgroundBash.hasRunning(sessionId);
  }

  /** 会话是否仍存在。订阅前校验用：已删除的会话不能假装订阅成功。 */
  hasSession(sessionId: string): boolean {
    return this.deps.sessions.findById(sessionId) !== null;
  }

  /**
   * 启动一轮执行：立即写用户行并返回，不等模型结束（慢模型下"点了发送没反应"）。
   * 前置校验在 assertCanSend（session-send-guard.ts），startTurn 内再查一次防
   * 校验与调用之间的并发插入（TOCTOU）。方法名不用 `send`：避免与 RPC 发送入口混淆。
   */
  startTurn(
    sessionId: string,
    text: string,
    attachments?: readonly ChatAttachmentRef[],
    turn?: StartTurnOptions,
  ): Promise<void> {
    if (this.closing) return Promise.reject(new Error("session.host-closing"));
    if (this.fileChangeService.isRewinding(sessionId)) return Promise.reject(new Error("session.busy"));
    return this.trackWork(this.executeTurn(sessionId, text, attachments, turn));
  }

  private async executeTurn(
    sessionId: string,
    text: string,
    attachments?: readonly ChatAttachmentRef[],
    turn?: StartTurnOptions,
  ): Promise<void> {
    const prepared = assertCanSend(this.deps, this.activeTurns, sessionId, turn?.modelSelection);
    const { session, project, model, providerConfig } = prepared;
    // 新输入优先。放弃旧快照上的手动压缩，防止迟到的摘要落入新一轮历史。
    this.manualCompactions.get(sessionId)?.abort();

    const turnId = createId("evt");
    const abort = new AbortController();

    // 1) turn 边界行：ZCode 的 turnHeader 在 userInput 之前，state=running。
    const header = this.frames.appendRow(sessionId, turnId, {
      kind: "turnHeader",
      origin: turn?.origin ?? "userInput",
      state: "running",
      startedAt: nowMs(),
    }) as ConversationRowOf<"turnHeader">;

    // 行投影独立于编排：runtime 只管事件，投影决定行怎么变。
    // 工具行缓存随投影 per-turn 持有，跨轮复用会让上一轮的行被本轮覆盖。
    const projection = new TurnProjection({
      append: (partial) => this.frames.appendRow(sessionId, turnId, partial),
      update: (row, op) => this.frames.updateRow(sessionId, row, op),
      onMicrocompact: (payload) =>
        this.compactor.persistMicrocompact(sessionId, payload),
    });
    const checkpoints = this.deps.sessions.fileCheckpoints;

    let meta: SessionMetaState = {
      title: session.title,
      titleSource: session.titleSource,
    };
    let outcome: ConversationRowOf<"turnHeader">["state"] = "completedSuccess";
    let lastError: SessionErrorInfo | null = null;

    // header 落库后的失败必须走 finally 收尾：抛错后 turnHeader 永远 running、
    // activeTurns 未登记，界面无法停止。
    try {
      this.deps.sessions.setPhase(sessionId, "running", null);

      // 先登记 running 再异步水合（附件要读盘）：否则队列续跑会出现
      // "上一轮已结束、下一轮还没开始"的空闲窗口（isRunning=false），
      // UI 与等待方都会把它当成真正空闲；ZCode 同样先进入 running 再读历史。
      this.activeTurns.set(sessionId, {
        abort,
        turnId,
        projection,
        stopping: false,
        startedAtMs: header.startedAt ?? nowMs(),
        permissionWaitMs: 0,
        permissionWaitStartedAt: null,
        goalTargetId: turn?.goalTargetId ?? null,
        goalStartedAtMs: turn?.goalTargetId ? nowMs() : null,
      });
      // goal 跑动起点必须在登记 running 之后立刻落账：UI 的跑动计时与
      // 「active 且有跑动起点」的冷恢复收口都读这一列（ZCode startTargetRun）。
      if (turn?.goalTargetId) {
        this.goals.noteTurnStarted(sessionId, turn.goalTargetId, nowMs());
      }

      this.frames.broadcastState(sessionId, {
        control: this.controlFor(sessionId),
        meta,
        inputRouting: projectInputRouting(this.activeTurns.has(sessionId)),
      });

      // 在首次异步发现技能前发布原文。队列消费仍和用户行同事务，历史不含本轮输入。
      const rowsBeforeTurn = this.deps.sessions.readRows(sessionId);
      const userInput = this.frames.appendRow(sessionId, turnId, {
        kind: "userInput", text,
        ...(turn?.modelInput !== undefined ? { modelInput: turn.modelInput } : {}),
        ...(attachments?.length ? { attachments: [...attachments] } : {}),
      }, turn?.queueItemId) as ConversationRowOf<"userInput">;
      if (header.origin === "userInput") this.backgroundBash.clearEnded(sessionId);
      let textWithSkillContext: string | undefined;
      if (turn?.modelInput === undefined && !isAuxiliarySessionKind(session.sessionKind) && header.origin === "userInput") {
        const activated = await this.deps.skills?.buildPromptContext?.({ workspacePath: project.rootPath, prompt: text });
        if (activated?.activatedSkillNames.length) {
          textWithSkillContext = activated.prompt;
          const row = { ...userInput, textWithSkillContext };
          this.frames.updateRow(sessionId, row, { op: "row.upserted", row });
        }
      }
      await this.skillsAnnouncer.afterHistoryCaptured(sessionId, turnId, rowsBeforeTurn);
      await this.agentListingAnnouncer.afterHistoryCaptured(
        sessionId, turnId, rowsBeforeTurn,
        this.deps.subagentPort !== undefined && !isAuxiliarySessionKind(session.sessionKind),
        project.rootPath,
      );
      abort.signal.throwIfAborted();
      const provider = this.deps.createProvider({
        providerId: model.providerId,
        modelId: model.modelId,
        baseUrl: providerConfig.baseUrl,
        apiKey: providerConfig.apiKey,
        kind: providerConfig.kind,
        reasoningLevel: model.options?.reasoningLevel,
      });
      const reader = this.deps.attachmentReader;
      // 模型输入优先级：展开文本（/init、自定义命令）> 技能上下文 > 原文。
      // 展开文本已是完整任务书，不再叠技能正文，避免双重注入。
      const effectiveModelText =
        turn?.modelInput ?? textWithSkillContext ?? text;
      const userContent = await buildUserMessageContent(effectiveModelText, attachments, reader, "error");
      const history = await hydrateChatHistory(rowsBeforeTurn, reader);
      // 水合层给出可压缩前缀，当前输入和之后的完整工具批次永远保留。
      // 3) 自动标题（照 ZCode titleSource）：只覆盖 default，生成后置 generated。
      if (session.titleSource === "default" && text.trim().length > 0) {
        const nextTitle = deriveTitle(text);
        this.deps.sessions.setAutoTitle(sessionId, nextTitle);
        meta = { title: nextTitle, titleSource: "generated" };
      }

      // 工具表在本轮按模型请求刷新：MCP tools/list_changed 轮内生效
      // （组装与刷新逻辑在 session-tool-table.ts，不含 IO）。
      const skillPort = this.deps.skills?.port;
      const toolPolicy = createTurnToolPolicy(
        session.sessionKind,
        turn?.allowToolNames,
        turn?.disallowToolNames,
      );
      const backgroundBash = isAuxiliarySessionKind(session.sessionKind) ? undefined : this.backgroundBash;
      const toolTable = createToolTableRefresher(
        this.deps.mcp, skillPort, this.deps.subagentPort, toolPolicy, backgroundBash,
      );

      // 本轮实际组装输入（圆环分项在此分类，与 ZCode
      // `buildContextUsageSnapshot` 在请求前分类同口径；结果在轮尾投影）。
      const turnSystemPrompt = buildSystemPrompt(
        project.rootPath,
        turn?.systemPromptAppend,
      );
      const turnTools = toolTable
        ? toolTable.tools
        : buildToolRegistry(this.deps.mcp, skillPort, this.deps.subagentPort, toolPolicy, backgroundBash);
      await runTurn({
        sessionId,
        turnId,
        rootPath: project.rootPath,
        systemPrompt: turnSystemPrompt,
        history: history.messages,
        context: this.compactor.stepContext({ sessionId, model, provider, history, systemPrompt: turnSystemPrompt, signal: abort.signal }),
        userInput: typeof userContent === "string" ? userContent : effectiveModelText,
        ...(typeof userContent === "string" ? {} : { userContent }),
        provider,
        tools: turnTools,
        ...(toolTable ? { refreshTools: toolTable.refreshTools } : {}),
        permissions: this.permissionBrokerFor(session, turn),
        readFileState: this.readStateFor(sessionId),
        prepareFileChange: (change) => checkpoints.prepare(sessionId, turnId, change),
        recordFileChange: (change) => checkpoints.settle(sessionId, turnId, change, "applied"),
        readTodos: () => this.todosBySession.get(sessionId) ?? [],
        writeTodos: (todos) => {
          if (todos.length === 0) this.todosBySession.delete(sessionId);
          else this.todosBySession.set(sessionId, todos);
          // 目标轮同时记录本轮计划，胶囊和重新订阅使用同一份迭代快照。
          const goal = turn?.goalTargetId ? this.goals.recordPlan(sessionId, turn.goalTargetId, todos) : null;
          this.frames.broadcastState(sessionId, { todos, ...(goal ? { goal } : {}) });
        },
        signal: abort.signal,
        events: projection,
        ...(turn?.maxSteps !== undefined ? { maxSteps: turn.maxSteps } : {}),
        ...this.compactor.microcompactTurnInput(model, sessionId),
      });

      // 收尾：把流式行标记为完成，避免 UI 一直显示"正在输入"。
      projection.settle("complete");
    } catch (error) {
      if (turn?.queueItemId) this.queue.restore(sessionId, turn.queueItemId);
      if (abort.signal.aborted || isAbort(error)) {
        // 用户停止：终态是 completedInterrupted，不是"失败"。
        outcome = "completedInterrupted";
        projection.settle("interrupted");
      } else {
        outcome = "failed";
        // Provider 错误分类（ZCode `normalizeStreamError` 的宿主化）：窗口超限 /
        // 内容过滤 / 一般请求错误给不同的 code 与 recoverable，UI 才能决定
        // 是否给重试入口，而不是一律"轮失败了"。
        const classified = error instanceof UnavailableAttachmentError
          ? { code: "fault.attachmentUnavailable", message: error.message, recoverable: true, detail: undefined }
          : classifyModelError(error, providerConfig.apiKey);
        lastError = {
          code: classified.code,
          message: classified.message,
          recoverable: classified.recoverable,
          at: nowMs(),
          source: error instanceof UnavailableAttachmentError ? "runtime" : "provider",
          ...(classified.detail ? { detail: classified.detail } : {}),
        };
        // 错误进控制面（control.lastError），不再往时间线塞一条自造的 notice 行。
        projection.settle("failed");
      }
    } finally {
      // 上下文占用按模型步骤更新，累计用量只在本轮结束时记一次。
      this.state.recordUsage(sessionId, projection.currentUsage());
      // turn 收尾时间刷新（microcompact 空闲触发的基准；任何终态都算）。
      this.compactor.recordTurnCompleted(sessionId);
      // 权限等待不属于执行工时（ZCode header.activeMs）：收尾时把仍在挂起的
      // 等待也算进去，避免"等待授权 5 分钟"被显示成"已工作 5 分钟"。
      const permissionWaitMs = projectPermissionWaitMs(
        this.activeTurns.get(sessionId),
        nowMs(),
      );
      const fileChangeSummary = checkpoints.summary(sessionId, turnId);
      finalizeTurnRow({
        sessions: this.deps.sessions,
        frames: this.frames,
        sessionId,
        rowId: header.rowId,
        state: outcome,
        usage: projection.currentUsage(),
        context: this.state.usageFor(sessionId).contextWindow,
        permissionWaitMs,
        ...(fileChangeSummary ? { fileChanges: fileChangeSummary } : {}),
      });
      // goal 续跑轮收尾记账（在 activeTurns 删除前读回本轮身份；普通轮跳过）。
      // 中断时 manager 内强制 paused，与 abortCurrentTurn 的先行暂停不冲突。
      const goalTurn = this.activeTurns.get(sessionId);
      const goalUsage = projection.currentUsage();
      this.activeTurns.delete(sessionId);
      if (goalTurn?.goalTargetId && goalTurn.goalStartedAtMs !== null) {
        this.goals.accountTurnCompletion({
          sessionId,
          targetId: goalTurn.goalTargetId,
          startedAtMs: goalTurn.goalStartedAtMs,
          tokensUsedDelta:
            (goalUsage.inputTokens ?? 0) + (goalUsage.outputTokens ?? 0),
          interrupted: outcome === "completedInterrupted",
        });
      }
      this.permissions.resolveTurn(sessionId);
      // 会话级规则不能随轮次清理：ZCode `persistPermissionUpdates()` 只调
      // `grantSessionPermission()` 累积进 PermissionService 的 sessionRules，
      // 生命周期与会话一致。此前在轮尾 forgetSession 让「本会话始终允许」
      // 下一轮失效，用户被迫重复审批；清理由 forgetSession()（会话删除）负责。
      // 当前轮使用提交时的配置，轮尾重新投影用户为下一轮选中的模型。
      const nextUsage = this.compactor.usageFor(sessionId, true);
      // 行终态用 turnHeader 的闭集（failed），会话阶段用 phase 的闭集（error）：
      // 两者是同一事实的两个投影，但不能共用枚举 —— 阶段里没有 "failed"，
      // 行的状态里没有 "error"。
      this.deps.sessions.setPhase(
        sessionId,
        outcome === "failed" ? "error" : outcome,
        lastError,
      );
      // 自动标题可能在准备阶段已写入：失败收尾也要带 meta，否则侧栏标题会滞后。
      this.frames.broadcastState(sessionId, {
        control: this.controlFor(sessionId),
        meta,
        usage: nextUsage,
        inputRouting: projectInputRouting(this.activeTurns.has(sessionId)),
      });
      // 队列续跑必须放在所有收尾之后：activeTurns 已清空、phase 已落库，
      // 下一轮 send 的 assertCanSend 看到的是干净的会话状态。
      this.queue.afterTurn(sessionId, outcome);
      // 后台通知在队列续跑之后投递：用户输入优先于系统通知（ZCode 的
      // command queue 里 task-notification 是 next 优先级、不抢占用户输入）。
      this.backgroundNotifications.drainIfIdle(
        sessionId,
        this.activeTurns.has(sessionId),
      );
      // goal 续跑验证最后：用户队列与后台通知都优先（ZCode
      // `yieldToPendingCommands` 同语义）。验证是异步链，起轮在后台进行，
      // 这里只触发不等待，失败只记日志（manager 内已兜底）。
      if (
        outcome === "completedSuccess" &&
        goalTurn?.goalTargetId &&
        !this.activeTurns.has(sessionId)
      ) {
        void this.goals.continueActiveTarget(sessionId).catch((error: unknown) => {
          this.logger.warn("goal continuation failed", {
            sessionId,
            error: error instanceof Error ? error.message : String(error),
          });
        });
      }
    }
  }

  /**
   * 投递一条后台任务完成通知（ZCode `enqueueBackgroundTaskNotification` 的 Vela 子集）。
   *
   * 会话空闲立即开 `backgroundResult` 轮；运行中排队，轮尾投递。
   * 与 `submit` 的区别：不经输入路由、不进用户队列面板，且文本是
   * `<task-notification>` XML（模型可见，UI 渲染为后台结果卡）。
   */
  enqueueBackgroundResult(sessionId: string, text: string): void {
    this.backgroundNotifications.enqueue(
      sessionId,
      text,
      this.activeTurns.has(sessionId),
    );
  }

  /**
   * 停止一个后台子代理（ZCode `stopSubagent` 命令）。
   *
   * 服务层不持有 runner，停止实现由装配层注入（AGENTS.md 记录的构造环：
   * SubagentService 与 runtime 互引，装配后 bindRuntime 打破）。
   * `executionId` 由 UI 从投影的 `stopControl` 原样带回，防止迟到请求停掉
   * 恢复后的新执行——这是 ZCode 该命令的核心约束。
   */
  async stopSubagent(
    taskId: string,
    executionId: string,
  ): Promise<{ stopped: boolean }> {
    const stop = this.deps.stopSubagent;
    if (!stop) return { stopped: false };
    return stop(taskId, executionId);
  }

  /**
   * 在父会话写 subagent 行（照 ZCode subagent 镜像事件进事件日志）。
   * start 时父轮一定在 activeTurns（Agent 工具正在执行）；取不到时用子会话 id
   * 作 turn 标签，保证行仍可展示。返回 rowId 供终态精确更新。
   */
  recordSubagentRow(input: {
    parentSessionId: string;
    parentToolCallId: string;
    subagentType: string;
    status: "running" | "success" | "failed" | "cancelled";
    summaryText: string;
    childSessionId: string;
    startedAt: number;
    endedAt?: number;
    /** 停止所需的执行代次（照 ZCode `stopControl`）：随投影下发给状态面板。 */
    stopControl?: { taskId: string; executionId: string };
  }): number | null {
    const turnId = this.activeTurns.get(input.parentSessionId)?.turnId ?? input.childSessionId;
    const row = this.frames.appendRow(input.parentSessionId, turnId, {
      kind: "subagent",
      parentToolCallId: input.parentToolCallId,
      subagentType: input.subagentType,
      status: input.status,
      summaryText: input.summaryText,
      childSessionId: input.childSessionId,
      backgrounded: true,
      startedAt: input.startedAt,
      ...(input.endedAt !== undefined ? { endedAt: input.endedAt } : {}),
    });
    // 投影与行同批写入：行给历史，投影给"现在有几个在跑"（composer 胶囊读它）。
    // 终态行（恢复时直接落终态）不进 running，只登记身份。
    if (input.status === "running") {
      this.subagents.reportRunning(input.parentSessionId, {
        childSessionId: input.childSessionId,
        // 状态面板靠它把投影行与 Agent 工具行对上（ZCode `toolCallId` 同职责）。
        toolCallId: input.parentToolCallId,
        subagentType: input.subagentType,
        title: input.summaryText,
        summary: input.summaryText,
        startedAt: input.startedAt,
        ...(input.stopControl ? { stopControl: input.stopControl } : {}),
      });
    }
    return row?.rowId ?? null;
  }

  /** 更新父会话 subagent 行终态（按 rowId，不依赖父轮是否还活跃）。 */
  updateSubagentRow(input: {
    parentSessionId: string;
    rowId: number;
    status: "running" | "success" | "failed" | "cancelled";
    summaryText: string;
    endedAt?: number;
  }): void {
    const rows = this.deps.sessions.readRows(input.parentSessionId);
    const row = rows.find(
      (candidate) => candidate.rowId === input.rowId && candidate.kind === "subagent",
    );
    if (!row) return;
    const next = {
      ...row,
      status: input.status,
      summaryText: input.summaryText,
      ...(input.endedAt !== undefined ? { endedAt: input.endedAt } : {}),
    } as ConversationRowOf<"subagent">;
    this.frames.updateRow(input.parentSessionId, next, {
      op: "row.upserted",
      row: next,
    });
    // 终态同步到投影（行与投影是同一事实的两个投影，不能只翻一边）。
    const childSessionId = row.kind === "subagent" ? row.childSessionId : undefined;
    if (childSessionId && input.status !== "running") {
      this.subagents.reportEnded(input.parentSessionId, {
        childSessionId,
        status: input.status,
        summary: input.summaryText,
        ...(input.endedAt !== undefined ? { endedAt: input.endedAt } : {}),
      });
    }
  }

  /** 提交一条用户输入，按权威路由处理（ZCode `inputRouting`）：运行中入队
   * （不写行、不报 session.busy），空闲立即开始；startNow 抢占 / queue 强制入队。 */
  submit(
    sessionId: string,
    text: string,
    requestedDelivery?: RequestedDelivery,
    attachments?: readonly ChatAttachmentRef[],
    modelSelection?: QueueItem["modelSelection"],
  ): InputRouting["mode"] | Promise<AgentSendResult> {
    const selection = modelSelection ?? this.deps.sessions.findById(sessionId)?.model ?? undefined;
    if (this.closing) throw new Error("session.host-closing");
    const goal = attachments?.length ? null : parseGoalCommandText(text);
    // ZCode goal-compact.ts：目标和普通输入共用持久队列，保留 displayText 与命令身份。
    if (goal && "objective" in goal) {
      return this.deliverInput(sessionId, text, selection, requestedDelivery, undefined, undefined, "sendGoalCommand");
    }
    if (goal) {
      return this.goals.goalSession({ sessionId, action: goal.action }).then((result) => ({
        ok: true as const,
        ...(!result.startedTurn && result.response ? { response: result.response } : {}),
      }));
    }
    const instructions = parseCompactCommand(text, attachments);
    if (instructions !== null) {
      return this.compactNow(sessionId, instructions).then(({ compacted }) => ({ ok: true as const, compacted }));
    }
    const invocation = attachments?.length ? null : parseSlashInvocation(text);
    if (invocation && (invocation.name === "init" || !isReservedCommandName(invocation.name))) {
      return this.expandSlashCommand(sessionId, text, invocation).then((modelInput) => {
        this.deliverInput(sessionId, text, selection, requestedDelivery, attachments, modelInput);
        return { ok: true as const };
      });
    }
    return this.deliverInput(sessionId, text, selection, requestedDelivery, attachments);
  }

  private deliverInput(
    sessionId: string, text: string, selection: QueueItem["modelSelection"], requestedDelivery?: RequestedDelivery,
    attachments?: readonly ChatAttachmentRef[], modelInput?: string, commandKind?: QueueItem["commandKind"],
  ): InputRouting["mode"] {
    // 展开自定义命令期间会话可能被删除、关闭或转为运行态，投递前重判。
    if (this.closing) throw new Error("session.host-closing");
    const running = this.activeTurns.has(sessionId);
    if (requestedDelivery === "queue" || (running && requestedDelivery !== "startNow")) {
      // 入队不写行：队列项还不是对话内容（ZCode enqueue 同语义）。
      if (!this.hasSession(sessionId)) throw new Error("session.not-found");
      if (text.trim().length === 0 && (attachments?.length ?? 0) === 0) {
        throw new Error("agent.empty-input");
      }
      this.queue.enqueue(sessionId, text, attachments, modelInput, commandKind, selection);
      return "enqueue";
    }
    if (this.fileChangeService.isRewinding(sessionId)) throw new Error("session.busy");
    if (!running) assertCanSend(this.deps, this.activeTurns, sessionId, selection);
    // Persist the handoff before acknowledging the submission, even on the idle path.
    this.queue.preemptWith(sessionId, text, attachments, modelInput, commandKind, selection);
    return "startNow";
  }

  /** 编辑排队命令时按新参数重新展开，避免旧的 modelInput 覆盖用户新输入。 */
  async editQueued(sessionId: string, queueItemId: string, text: string): Promise<void> {
    const item = this.queue.stateFor(sessionId).items.find((entry) => entry.queueItemId === queueItemId);
    if (!item || item.state !== "queued") throw new Error("queue.not-found");
    if (item.text === text) return;
    const goal = item.attachments?.length ? null : parseGoalCommandText(text);
    if ((item.commandKind === "sendGoalCommand") !== Boolean(goal && "objective" in goal) ||
        (goal && !("objective" in goal)) || parseCompactCommand(text, item.attachments) !== null) {
      throw new Error("queue.command-kind-mismatch");
    }
    const invocation = goal || item.attachments?.length ? null : parseSlashInvocation(text);
    const modelInput = invocation && (invocation.name === "init" || !isReservedCommandName(invocation.name))
      ? await this.expandSlashCommand(sessionId, text, invocation) : undefined;
    this.queue.edit(sessionId, queueItemId, text, modelInput);
  }

  /** 只有命令不存在才降级为原文，读取或展开失败必须返回给发送方。 */
  private async expandSlashCommand(
    sessionId: string, text: string, invocation: { name: string; args: string },
  ): Promise<string | undefined> {
    const session = this.deps.sessions.findById(sessionId);
    if (!session) throw new Error("session.not-found");
    const project = this.deps.projects.findById(session.projectId);
    if (!project) throw new Error("project.not-found");
    const { rootPath } = project;
    let modelInput: string | undefined;
    const builtin = resolveBuiltinPromptCommand({ text, workingDirectory: rootPath });
    if (builtin !== undefined) {
      modelInput = builtin;
    } else {
      try {
        const pluginCommandRoots = this.deps.pluginCommandRoots
          ? await this.deps.pluginCommandRoots().catch(() => [])
          : [];
        const command = await loadCustomCommand({
          workingDirectory: rootPath,
          ...(this.deps.homeDirectory
            ? { homeDirectory: this.deps.homeDirectory }
            : {}),
          ...(pluginCommandRoots.length > 0
            ? { extraCommandRoots: pluginCommandRoots }
            : {}),
          name: invocation.name,
        });
        modelInput = expandCustomCommandPrompt({
          args: invocation.args,
          name: command.name,
          scope: command.scope,
          source: command.source,
          content: command.content,
          skills: command.skills,
        }).prompt;
      } catch (error) {
        if (error instanceof Error && error.message === "custom-command.not-found") {
          modelInput = undefined;
        } else {
          throw error;
        }
      }
    }
    return modelInput;
  }

  /**
   * fire-and-forget 开轮（含子代理的 child 轮与后台通知轮）。
   *
   * 走到这里前置校验已经通过；落行之后的失败由 startTurn 内部收尾，
   * 这里只兜拿不到行之前的意外（如会话在两步之间被删），日志是唯一出口。
   */
  launchTurn(
    sessionId: string,
    text: string,
    attachments?: readonly ChatAttachmentRef[],
    turn?: StartTurnOptions,
    onFailure?: () => void,
  ): void {
    void this.startTurn(sessionId, text, attachments, turn).catch(
      (error: unknown) => {
        this.logger.error("turn failed", {
          sessionId,
          message: error instanceof Error ? error.message : String(error),
        });
        onFailure?.();
      },
    );
  }

  async compactNow(
    sessionId: string,
    instructions?: string,
  ): Promise<{ compacted: boolean }> {
    if (this.closing) throw new Error("session.host-closing");
    if (this.isRunning(sessionId) || this.manualCompactions.has(sessionId)) throw new Error("session.busy");
    const prepared = assertCanSend(this.deps, this.activeTurns, sessionId);
    const abort = new AbortController();
    this.manualCompactions.set(sessionId, abort);
    try {
      return await this.trackWork(this.compactor.compactNow({
        sessionId,
        model: prepared.model,
        providerConfig: prepared.providerConfig,
        signal: abort.signal,
        ...(instructions ? { instructions } : {}),
      }));
    } finally {
      this.manualCompactions.delete(sessionId);
    }
  }

  fileChangesFor(sessionId: string, turnId: string) {
    return this.fileChangeService.fileChangesFor(sessionId, turnId);
  }
  previewFileRewind(sessionId: string, turnId: string) {
    return this.fileChangeService.previewFileRewind(sessionId, turnId);
  }
  rewindFiles(sessionId: string, turnId: string, resume?: boolean) {
    if (this.closing) throw new Error("session.host-closing");
    if (this.hasActiveWork(sessionId)) throw new Error("session.busy");
    return this.trackWork(this.fileChangeService.rewindFiles(sessionId, turnId, resume));
  }
  recoverInterruptedRewinds(): Promise<void> { return this.fileChangeService.recoverInterruptedRewinds(); }
  cancel(sessionId: string): void {
    this.manualCompactions.get(sessionId)?.abort();
    this.queue.cancelPromotions(sessionId);
    this.abortCurrentTurn(sessionId);
  }

  private abortCurrentTurn(sessionId: string): void {
    const active = this.activeTurns.get(sessionId);
    // Stop 作用于任何 foreground work 时 active 目标强制 paused
    // （ZCode `stopPausesActiveGoalTarget`）：否则 verifier 收到 abort 前
    // 队列仍持有 stopRequested，目标带着 active 继续续跑，用户点停止却停不住。
    const goal = this.deps.sessions.goals.read(sessionId);
    if (goal?.status === "active") {
      const paused = this.deps.sessions.goals.updateStatus(sessionId, "paused");
      if (paused) this.frames.broadcastState(sessionId, { goal: paused });
    }
    if (!active || active.stopping) {
      active?.abort.abort();
      return;
    }
    // 先进入 stopping 再 abort：UI 需要立刻看到"正在停止"，而不是等整轮收口后跳终态。
    active.stopping = true;
    this.frames.broadcastState(sessionId, {
      control: this.controlFor(sessionId),
    });
    active.abort.abort();
  }

  // ── 输入队列（ZCode queue 段；状态机在 SessionInputQueue）──────────────────

  /**
   * 启动恢复：从持久化的 `subagent` 行回填投影（ZCode 从事件日志重放投影同效果）。
   *
   * 为什么要回填：投影是 Host 内存态，进程重启后如果只靠新 report 重建，
   * 历史会话就永远不会再出现活动胶囊与子会话目录入口（行还在，但 UI 读投影）。
   *
   * 收口规则：上个进程残留的 running 行代表一个随进程一起死掉的执行，
   * 按 cancelled 回填——不能把"已经没有进程在跑"谎报成"活跃中"。
   * 标题优先取 child 会话标题（= 派发时的任务描述），行里的 summaryText 是
   * 完成通知措辞（`Agent "…" finished`），不能当标题显示。
   */
  private hydrateSubagentProjection(): void {
    for (const { sessionId, row } of this.deps.sessions.readSubagentRows()) {
      const childSessionId = row.childSessionId;
      if (!childSessionId) continue;
      const title =
        this.deps.sessions.findById(childSessionId)?.title?.trim() ||
        row.subagentType;
      this.subagents.seed(sessionId, {
        childSessionId,
        toolCallId: row.parentToolCallId,
        subagentType: row.subagentType,
        title,
        summary: row.summaryText,
        status: row.status === "running" ? "cancelled" : row.status,
        startedAt: row.startedAt,
        endedAt:
          row.status === "running"
            ? // 崩溃遗留：没有真实结束时刻，用最后已知时刻收口，不伪造时长。
              (row.endedAt ?? row.startedAt ?? row.createdAt)
            : row.endedAt,
      });
    }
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
    this.todosBySession.delete(sessionId);
    this.compactor.forget(sessionId);
    this.permissions.resolveAll(sessionId, "deny");
    this.state.deleteSession(sessionId);
    this.queue.forget(sessionId);
    this.backgroundBash.forget(sessionId);
    this.frames.forget(sessionId);
    this.subagents.forget(sessionId);
    this.permissionBroker.forgetSession(sessionId);
    this.permissions.externalReads.forget(sessionId);
    // 被删会话的挂起后台通知一并丢弃：向不存在的会话开轮只会撞 session.not-found。
    this.backgroundNotifications.forget(sessionId);
    this.goals.forget(sessionId);
  }

  get externalReads() {
    return this.permissions.externalReads;
  }

  /** 回应用户裁决（会话校验与"始终允许"规则的处理在协调器里）。 */
  respondPermission(
    ...args: Parameters<SessionPermissionCoordinator["respond"]>
  ): void {
    this.permissions.respond(...args);
  }

  private trackWork<T>(operation: Promise<T>): Promise<T> {
    this.pendingWork.add(operation);
    return operation.finally(() => this.pendingWork.delete(operation));
  }

  async dispose(): Promise<void> {
    this.closing = true;
    this.queue.clear();
    this.backgroundNotifications.clear();
    this.goals.clear();
    for (const abort of this.manualCompactions.values()) abort.abort();
    for (const [, active] of this.activeTurns) active.abort.abort();
    await Promise.allSettled([...this.pendingWork, this.backgroundBash.dispose()]);
    this.activeTurns.clear();
    this.permissions.externalReads.clear();
    this.frames.dispose();
    this.readFileStates.clear();
    this.todosBySession.clear();
    this.compactor.clear();
    this.state.clear();
  }

  private readStateFor(sessionId: string): ReadFileStateMap {
    return ensureReadState(this.readFileStates, sessionId);
  }

  /**
   * 本轮使用的权限 broker。
   *
   * 普通会话直接用共享 broker；**auxiliary 会话（子代理）**在它外面包一层
   * `createSubagentInteractionBroker`（逐字照 ZCode `deriveChildClientPorts`）：
   * 把 `sessionId` 改写成父会话、附 `origin` 标注来源。理由与 ZCode 相同——
   * child 是只读辅助会话，用户看不到它的审批条，请求必须落到父会话；
   * 而 `parentSessionId` 由 runtime 从会话行读，调用方给不了错的值。
   *
   * 拒绝把这一步放在 `SessionPermissionCoordinator` 里：那里是"挂起交互的
   * 状态机"，改路由是**对外端口**的职责，放在状态层会让每个读 pending 的
   * 地方都要再推一次落点。
   */
  private permissionBrokerFor(
    session: Session,
    turn: StartTurnOptions | undefined,
  ): PermissionBroker {
    if (!isAuxiliarySessionKind(session.sessionKind)) return this.permissionBroker;
    const parentSessionId = session.parentSessionId;
    if (!parentSessionId) return this.permissionBroker;
    const interaction = turn?.subagentInteraction;
    return createSubagentInteractionBroker(this.permissionBroker, {
      agentId: interaction?.agentId ?? session.id,
      agentType: interaction?.agentType ?? "general-purpose",
      childSessionId: session.id,
      description: interaction?.description ?? session.title,
      parentSessionId,
      ...(interaction?.parentToolCallId !== undefined
        ? { parentToolCallId: interaction.parentToolCallId }
        : {}),
    });
  }

  /**
   * 队列续跑入口（SessionInputQueue 的 startTurn 钩子）。
   *
   * 只有前置校验会在这里抛出（落行之后的失败由 startTurn 内部收尾）；失败把
   * 文本放回队首——用户的输入意图不能因为一次配置错误消失。
   */
  private startQueuedTurn(
    sessionId: string,
    item: QueueItem,
  ): void {
    if (!this.hasSession(sessionId)) return;
    const restore = () => this.queue.restore(sessionId, item.queueItemId);
    const options: StartTurnOptions = { queueItemId: item.queueItemId, modelInput: item.modelInput, modelSelection: item.modelSelection };
    if (item.commandKind === "sendGoalCommand") {
      try {
        if (this.closing || this.fileChangeService.isRewinding(sessionId)) throw new Error("session.busy");
        assertCanSend(this.deps, this.activeTurns, sessionId, item.modelSelection);
        const command = parseGoalCommandText(item.text);
        if (!command || !("objective" in command)) throw new Error("queue.command-kind-mismatch");
        const target = this.goals.setTarget(sessionId, command.objective);
        options.goalTargetId = target.targetId;
        options.modelInput = formatGoalContinuationPrompt(target);
      } catch (error) {
        restore();
        this.logger.warn("queued goal could not start", { sessionId, error: String(error) });
        return;
      }
    }
    this.launchTurn(sessionId, item.text, item.attachments, options, restore);
  }

  /**
   * 目标管理入口（`/goal`）：状态机在 SessionGoalManager，这里只做转发，
   * 保证 AgentService 不直接认仓储。模型准入在 manager 内先于状态写入。
   */
  async goalSession(input: {
    sessionId: string;
    action: GoalAction;
    objective?: string;
  }): Promise<GoalResult> {
    return this.goals.goalSession(input);
  }

  /**
   * verifier 用的 provider：会话当前模型（与普通轮同一条工厂链）。
   * 会话/模型/配置任一缺失返回 null——准入据此拒绝，不抛半截错误。
   */
  private resolveSessionProvider(sessionId: string) {
    const session = this.deps.sessions.findById(sessionId);
    const model = session?.model;
    if (!model) return null;
    const config = this.deps.resolveProviderConfig(model.providerId, model.modelId);
    if (!config) return null;
    return this.deps.createProvider({
      providerId: model.providerId,
      modelId: model.modelId,
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      kind: config.kind,
      reasoningLevel: model.options?.reasoningLevel,
    });
  }

  refreshContext(sessionId: string): void {
    if (this.activeTurns.has(sessionId)) return;
    const usage = this.compactor.usageFor(sessionId, true);
    this.frames.broadcastState(sessionId, { usage });
  }

  refreshProviderContexts(providerId: string): void {
    for (const id of this.state.sessionIdsWithUsage()) {
      if (this.deps.sessions.findById(id)?.model?.providerId === providerId) this.refreshContext(id);
    }
  }

  private controlFor(sessionId: string): SessionControl {
    const active = this.activeTurns.get(sessionId);
    return projectControl({
      session: this.deps.sessions.findById(sessionId),
      active:
        active === undefined
          ? undefined
          : { stopping: active.stopping, startedAtMs: active.startedAtMs },
      lastError: this.deps.sessions.readLastError(sessionId),
    });
  }
}

/**
 * 解析 `/compact [instructions]`（`compress` 是别名，照 ZCode 前端分类）。
 *
 * 返回值三态用 `null` 与空字符串区分：
 * - `null` = 不是 compact 命令（按普通输入继续走 submit）；
 * - `""` = 是 compact 且无说明；
 * - 非空 = 是 compact，值为说明全文（`compactNow` 的 instructions）。
 *
 * 带附件时不是命令（与 goal 同门禁）。纯函数，submit 分发与测试共用。
 */
function parseCompactCommand(
  text: string,
  attachments?: readonly ChatAttachmentRef[],
): string | null {
  if (attachments?.length) return null;
  const trimmed = text.trim();
  const match = /^\/(compact|compress)(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (!match) return null;
  return match[2]?.trim() ?? "";
}
