import type {
  ConversationFrame,
  ConversationRow,
  ConversationRowOf,
  DeltaOp,
  ModelSelection,
  PermissionDecision,
  SessionStatus,
} from "@vela/shared";
import { createId, nowMs } from "@vela/shared";
import {
  PolicyPermissionBroker,
  ToolRegistry,
  defaultTools,
  runTurn,
  type ChatMessage,
  type ModelProvider,
  type PermissionRequest as RuntimePermissionRequest,
} from "@vela/agent-core";
import { Emitter, type Event } from "@vela/rpc";
import type { SessionRepository } from "./session-repository.js";
import type { ProjectRepository } from "./project-repository.js";

/**
 * 会话运行时：把"Agent 执行"翻译成"可订阅的行增量"。
 *
 * 职责边界刻意收得很窄：
 * - 它拥有**正在运行**的 turn（AbortController、当前订阅者）。
 * - 它不拥有持久化（交给 SessionRepository），也不拥有协议（交给 rpc peer）。
 * - 它对前端的唯一输出是 ConversationFrame，前端不需要理解 Agent 内部发生了什么。
 *
 * 为什么订阅与执行放在同一个对象里：delta 必须在写入存储的同时推送，
 * 否则"落库成功但推送失败"会让客户端永久缺行；两者在同一处即可保证
 * 推送目标始终是当前活跃订阅者集合。
 */

export interface ConversationSubscriber {
  subscriptionId: string;
  sessionId: string;
  onFrame(frame: ConversationFrame): void;
}

export interface PermissionPrompt {
  request: RuntimePermissionRequest;
  resolve(decision: PermissionDecision): void;
}

export interface SessionRuntimeEvents {
  /** 权限提示。Host 订阅它并转成 RPC 请求，runtime 因此不认识 RPC。 */
  readonly onDidRequestPermission: Event<PermissionPrompt>;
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
}

interface ActiveTurn {
  abort: AbortController;
  turnId: string;
}

export class SessionRuntime {
  private readonly emitters = new Map<string, Emitter<ConversationFrame>>();
  private readonly activeTurns = new Map<string, ActiveTurn>();
  private readonly pendingPermissions = new Map<string, PermissionPrompt>();
  private readonly permissionBroker: PolicyPermissionBroker;
  private readonly permissionEmitter = new Emitter<PermissionPrompt>();

  /** 事件面：Host 订阅它把权限请求转成 RPC。 */
  readonly events: SessionRuntimeEvents;

  constructor(private readonly deps: SessionRuntimeDeps) {
    this.events = { onDidRequestPermission: this.permissionEmitter.event };
    this.permissionBroker = new PolicyPermissionBroker({
      request: (request, signal) => this.requestPermission(request, signal),
    });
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
      const session = this.deps.sessions.findById(sessionId);
      if (session) {
        listener({
          subscriptionId: sessionId,
          fromSeq: 0,
          toSeq: this.deps.sessions.currentSeq(sessionId),
          payload: {
            kind: "snapshot",
            sessionId,
            status: session.status,
            title: session.title,
            rows: this.deps.sessions.readRows(sessionId),
          },
        });
      }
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

    const turnId = createId("evt");
    const abort = new AbortController();
    this.activeTurns.set(sessionId, { abort, turnId });

    // 工具行缓存必须 per-turn：跨轮次复用会让"上一轮的工具行"被本轮更新覆盖。
    const toolRows = new Map<string, ConversationRowOf<"toolCall">>();

    try {
      // 1) 用户输入行：先落库再广播，保证"看到的"与"存下的"一致。
      this.appendRow(sessionId, turnId, { kind: "userInput", text });

      const nextTitle =
        !session.titleLocked && session.title === DEFAULT_SESSION_TITLE
          ? deriveTitle(text)
          : session.title;
      if (nextTitle !== session.title) {
        this.deps.sessions.patch(sessionId, { title: nextTitle });
      }
      this.deps.sessions.setStatus(sessionId, "running");
      this.broadcastStatus(sessionId, "running", nextTitle);

      // 2) turn 分隔行：让时间线能显示本轮状态与用量。
      const divider = this.appendRow(sessionId, turnId, {
        kind: "turnDivider",
        state: "running",
        modelLabel: modelLabel(model),
        inputTokens: null,
        outputTokens: null,
      }) as ConversationRowOf<"turnDivider">;

      const provider = this.deps.createProvider({
        providerId: model.providerId,
        modelId: model.modelId,
        baseUrl: providerConfig.baseUrl,
        apiKey: providerConfig.apiKey,
        kind: providerConfig.kind,
      });

      const history = toChatHistory(this.deps.sessions.readRows(sessionId));
      let streamingRow: ConversationRowOf<"assistantText"> | null = null;
      let usage: { inputTokens: number | null; outputTokens: number | null } = {
        inputTokens: null,
        outputTokens: null,
      };

      try {
        await runTurn({
          sessionId,
          turnId,
          rootPath: project.rootPath,
          systemPrompt: buildSystemPrompt(project.rootPath),
          history,
          userInput: text,
          provider,
          tools: new ToolRegistry(defaultTools),
          permissions: this.permissionBroker,
          signal: abort.signal,
          events: {
            onTextDelta: (delta) => {
              if (streamingRow === null) {
                streamingRow = this.appendRow(sessionId, turnId, {
                  kind: "assistantText",
                  text: delta,
                  streaming: true,
                }) as ConversationRowOf<"assistantText">;
                return;
              }
              const next: ConversationRowOf<"assistantText"> = {
                ...streamingRow,
                text: streamingRow.text + delta,
              };
              streamingRow = next;
              this.updateRow(sessionId, next, {
                op: "row.delta",
                rowId: next.rowId,
                append: delta,
              });
            },
            onReasoningDelta: () => {
              // 推理内容暂不入行：先保证主文本与工具调用正确，推理展示后续再开。
            },
            onRowAppended: (row) => {
              const persisted = this.appendRow(sessionId, turnId, {
                kind: "toolCall",
                toolCallId: row.toolCallId,
                toolName: row.toolName,
                status: "inputStreaming",
                inputText: row.inputText,
                input: null,
                output: null,
                error: null,
                startedAt: nowMs(),
                endedAt: null,
              }) as ConversationRowOf<"toolCall">;
              toolRows.set(row.toolCallId, persisted);
            },
            onRowUpdated: (row) => {
              const existing = toolRows.get(row.toolCallId);
              if (!existing) return;
              const next: ConversationRowOf<"toolCall"> = {
                ...existing,
                ...row,
                rowId: existing.rowId,
              };
              toolRows.set(row.toolCallId, next);
              this.updateRow(sessionId, next, { op: "row.upserted", row: next });
            },
            onUsage: (next) => {
              usage = next;
            },
          },
        });

        // 收尾：把流式行标记为完成，避免 UI 一直显示"正在输入"。
        if (streamingRow !== null) {
          const settled: ConversationRowOf<"assistantText"> = {
            ...(streamingRow as ConversationRowOf<"assistantText">),
            streaming: false,
          };
          this.updateRow(sessionId, settled, { op: "row.upserted", row: settled });
        }

        this.finalizeTurn(sessionId, divider.rowId, "completed", usage);
        this.deps.sessions.setStatus(sessionId, "idle");
        this.broadcastStatus(sessionId, "idle", nextTitle);
      } catch (error) {
        if (isAbort(error)) {
          this.finalizeTurn(sessionId, divider.rowId, "cancelled", usage);
          this.deps.sessions.setStatus(sessionId, "cancelled");
          this.broadcastStatus(sessionId, "cancelled", nextTitle);
          return;
        }
        const message = error instanceof Error ? error.message : String(error);
        this.appendRow(sessionId, turnId, { kind: "notice", level: "error", text: message });
        this.finalizeTurn(sessionId, divider.rowId, "failed", usage);
        this.deps.sessions.setStatus(sessionId, "error");
        this.broadcastStatus(sessionId, "error", nextTitle);
      }
    } finally {
      this.activeTurns.delete(sessionId);
      this.permissionBroker.forgetSession(sessionId);
      this.resolvePendingPermissions(sessionId, "deny");
    }
  }

  cancel(sessionId: string): void {
    this.activeTurns.get(sessionId)?.abort.abort();
  }

  respondPermission(requestId: string, decision: PermissionDecision): void {
    const pending = this.pendingPermissions.get(requestId);
    if (!pending) throw new Error("permission.not-found");
    this.pendingPermissions.delete(requestId);
    pending.resolve(decision);
  }

  dispose(): void {
    for (const [, active] of this.activeTurns) active.abort.abort();
    this.activeTurns.clear();
    for (const emitter of this.emitters.values()) emitter.dispose();
    this.emitters.clear();
    this.pendingPermissions.clear();
    this.permissionEmitter.dispose();
  }

  // -------------------------------------------------------------------------

  private requestPermission(
    request: RuntimePermissionRequest,
    signal: AbortSignal,
  ): Promise<PermissionDecision> {
    return new Promise<PermissionDecision>((resolve) => {
      const settle = (decision: PermissionDecision): void => {
        this.pendingPermissions.delete(request.requestId);
        signal.removeEventListener("abort", onAbort);
        resolve(decision);
      };
      const onAbort = (): void => settle("deny");
      signal.addEventListener("abort", onAbort, { once: true });

      this.pendingPermissions.set(request.requestId, { request, resolve: settle });
      this.permissionEmitter.fire({ request, resolve: settle });
    });
  }

  private resolvePendingPermissions(sessionId: string, decision: PermissionDecision): void {
    for (const [requestId, pending] of [...this.pendingPermissions]) {
      if (pending.request.sessionId !== sessionId) continue;
      this.pendingPermissions.delete(requestId);
      pending.resolve(decision);
    }
  }

  private appendRow(
    sessionId: string,
    turnId: string,
    partial: NewRowPartial,
  ): ConversationRow {
    const rowId = this.deps.sessions.allocateRowId(sessionId);
    const row = {
      rowId,
      sessionId,
      turnId,
      createdAt: nowMs(),
      ...partial,
    } as ConversationRow;
    const seq = this.deps.sessions.appendRow(sessionId, row);
    this.broadcast(sessionId, seq, [{ op: "row.appended", row }]);
    return row;
  }

  private updateRow(sessionId: string, row: ConversationRow, op: DeltaOp): void {
    const seq = this.deps.sessions.replaceRow(sessionId, row);
    this.broadcast(sessionId, seq, [op]);
  }

  private finalizeTurn(
    sessionId: string,
    rowId: number,
    state: ConversationRowOf<"turnDivider">["state"],
    usage: { inputTokens: number | null; outputTokens: number | null },
  ): void {
    const rows = this.deps.sessions.readRows(sessionId);
    const divider = rows.find((row) => row.rowId === rowId);
    if (!divider || divider.kind !== "turnDivider") return;

    const next: ConversationRowOf<"turnDivider"> = {
      ...divider,
      state,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
    };
    this.updateRow(sessionId, next, { op: "row.upserted", row: next });
  }

  private broadcastStatus(sessionId: string, status: SessionStatus, title: string): void {
    const seq = this.deps.sessions.currentSeq(sessionId);
    this.broadcast(sessionId, seq, [
      { op: "session.status", status },
      { op: "session.title", title },
    ]);
  }

  /**
   * 广播增量。
   *
   * 只有存在监听者时才构造并投递：`Emitter.listenerCount()` 为 0 时直接返回，
   * 避免"没人看也在算帧"的浪费。这一检查与 ZCode 的 `Emitter` 懒语义一致。
   */
  private broadcast(sessionId: string, seq: number, deltas: DeltaOp[]): void {
    const emitter = this.emitters.get(sessionId);
    if (!emitter || emitter.listenerCount() === 0) return;

    emitter.fire({
      subscriptionId: sessionId,
      fromSeq: seq - 1,
      toSeq: seq,
      payload: { kind: "deltas", deltas },
    });
  }
}

export const DEFAULT_SESSION_TITLE = "New session";

type NewRowPartial =
  | { kind: "userInput"; text: string }
  | { kind: "assistantText"; text: string; streaming: boolean }
  | {
      kind: "toolCall";
      toolCallId: string;
      toolName: string;
      status: ConversationRowOf<"toolCall">["status"];
      inputText: string;
      input: unknown;
      output: string | null;
      error: string | null;
      startedAt: number | null;
      endedAt: number | null;
    }
  | {
      kind: "turnDivider";
      state: ConversationRowOf<"turnDivider">["state"];
      modelLabel: string | null;
      inputTokens: number | null;
      outputTokens: number | null;
    }
  | { kind: "notice"; level: "info" | "warning" | "error"; text: string };

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

function modelLabel(model: ModelSelection): string {
  return model.providerId + "/" + model.modelId;
}

function deriveTitle(text: string): string {
  const single = text.replace(/\s+/g, " ").trim();
  if (single.length <= 60) return single;
  return single.slice(0, 57) + "...";
}

function buildSystemPrompt(rootPath: string): string {
  return [
    "You are Vela, an AI coding agent running on the user's desktop.",
    "You have tools to read, write, and edit files, search the workspace, and run shell commands.",
    "All file paths may be given relative to the workspace root.",
    "Be concise. Prefer doing over explaining. Verify your changes when practical.",
    "",
    "Workspace root: " + rootPath,
  ].join("\n");
}

/**
 * 把持久化的行还原成模型可见的对话历史。
 *
 * 只取 userInput 与 assistantText：工具调用行不重建，原因是工具结果属于
 * "上一轮执行的证据"，重新喂给模型既浪费 token，也可能让它误以为工具刚刚执行过。
 * 与 ZCode 一致——它的 history hydrator 同样只挑 provider-visible 的内容。
 */
function toChatHistory(rows: readonly ConversationRow[]): ChatMessage[] {
  const history: ChatMessage[] = [];
  for (const row of rows) {
    if (row.kind === "userInput") {
      history.push({ role: "user", content: row.text });
    } else if (row.kind === "assistantText" && row.text.trim().length > 0) {
      history.push({ role: "assistant", content: row.text });
    }
  }
  return history;
}
