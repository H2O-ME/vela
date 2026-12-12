import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createId,
  formatLocalAgentOutcome,
  formatLocalAgentTaskNotification,
  type AssistantTextRow,
  type ChatAttachmentRef,
  type SubagentCompletionNotification,
  type SubagentIdentity,
  type SubagentPort,
  type SubagentRunOptions,
  type SubagentRunRequest,
  type SubagentStopOptions,
  type SubagentTaskSnapshot,
} from "@vela/shared";
import type { SessionRepository } from "../session-repository.js";
import type { StartTurnOptions } from "../session-runtime-deps.js";
import {
  profileToolAllowlist,
  resolveAgentProfile,
  type AgentProfile,
} from "./profiles.js";

/**
 * 子代理 runner（对位 ZCode `core/src/subagent/runner.ts` 的后台分支）。
 *
 * 全量对齐 ZCode 的 child session 机制：子代理是**真实会话行**
 * （`sessionKind: "subagent_child"`，`parentSessionId` 指向父会话），
 * 整轮走 SessionRuntime —— 有帧流、有行投影、有权限裁决，可在子会话视图里
 * 只读回看；同时写输出目录（ZCode `<outputRoot>/<parentSessionId>/<agentId>/`
 * 的 metadata.json / output.txt）。
 *
 * 语义逐条对照：
 * - 后台启动：start() 立即返回身份，执行在后台（ZCode alwaysBackground）；
 * - 完成通知：终态构造 `<task-notification>`，经 onCompletion 由装配层
 *   `enqueueBackgroundResult` 注入父会话（ZCode `enqueueParentTaskNotification`）；
 * - 禁止嵌套：child 工具面剔除 Agent/Task（runtime 对 auxiliary 强制 +
 *   profile allowlist，ZCode `filterSubagentChildToolNames`）；
 * - 权限继承：child 会话落 `parent.permissionMode`（ZCode child 默认继承父模式，
 *   不强制 yolo）；审批在 child 自己的 pendingInteractions 里裁决；
 * - 停止：stopTask 经 `runtime.cancel(childSessionId)` 收口，终态由轮次
 *   settle 驱动（避免通知与行写入赛跑），`expectedExecutionId` 防停错代次。
 *
 * 偏离（AGENTS.md 已记）：不落 session-input 账本、无 SendMessage 续接 /
 * stall 提醒 / 崩溃对账（collectPreviousRuntimeAgentInterruptions）、
 * 无 Markdown 自定义 profile；childSessionId 用仓储铸造的 `ses_*` 而不是
 * ZCode 的 `createSessionId("subagent_<agentId>")` 派生（父子关系已经落在
 * `parent_session_id` 列，id 无需编码语义）。
 */

export interface SubagentServiceDeps {
  sessions: SessionRepository;
  /** 子代理输出目录根（`<userData>/agents`，ZCode `outputRootDir` 同职责）。 */
  agentsDir: string;
  /**
   * 运行期 profile 来源（ZCode `AgentDefinitionsSnapshot.activeAgents` 同职责）。
   *
   * 内置 + 用户 + 项目三级合并，**只含已启用**的条目：设置页禁用的 profile
   * 不能再被 `subagent_type` 选中（否则 UI 说关、模型还能派）。
   * 缺省时退回纯内置清单（测试与无设置服务的场景）。
   */
  listProfiles?(workspacePath: string | null): Promise<readonly AgentProfile[]>;
}

/**
 * runner 需要的 runtime 最小面（结构化，避免 service ↔ runtime 相互 import 具体类）。
 * `SessionRuntime` 天然满足：装配层在 runtime 构造后 `bindRuntime`。
 */
export interface SubagentRuntimeHost {
  startTurn(
    sessionId: string,
    text: string,
    attachments?: readonly ChatAttachmentRef[],
    turn?: StartTurnOptions,
  ): Promise<void>;
  cancel(sessionId: string): void;
  /**
   * 在父会话写一条 subagent 行（照 ZCode subagent 镜像事件进事件日志）。
   * 返回行号供终态更新；实现方（SessionRuntime）从 activeTurns 取父轮 turnId 并广播帧。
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
    /**
     * 停止所需的执行代次（照 ZCode `stopControl`）。
     *
     * 带进投影后，UI 的活动胶囊才有「停止」按钮：`taskId` 是 agentId，
     * `executionId` 防止迟到的 Stop 停掉恢复后的新执行。
     */
    stopControl?: { taskId: string; executionId: string };
  }): number | null;
  /** 更新已写的 subagent 行终态（按 rowId 精确更新，不依赖 turn 是否还在跑）。 */
  updateSubagentRow(input: {
    parentSessionId: string;
    rowId: number;
    status: "running" | "success" | "failed" | "cancelled";
    summaryText: string;
    endedAt?: number;
  }): void;
}

interface TaskRecord {
  snapshot: SubagentTaskSnapshot;
  profileName: string;
  /**
   * 启动时解析到的工具 allowlist（null = 不限制）。
   *
   * 必须在启动时定格：`runChild` 只持有任务记录，重新解析需要 profile
   * 候选集（磁盘扫描），而子代理跑起来之后改文件不应改变本轮工具面。
   */
  toolAllowlist: readonly string[] | null;
  disallowedTools?: readonly string[];
  /** 启动时定格的单轮往返上限（profile.maxTurns；ZCode `maxTurns ?? config ?? 4`）。 */
  maxTurns?: number;
  parentSessionId: string;
  parentToolCallId: string;
  agentOutputDir: string;
  metadataFile: string;
  /** 谁触发的停止；终态通知的 stoppedBy 措辞据此生成。 */
  stoppedBy?: "user" | "model";
  /** waitForTask 的等待者，finishTask 时逐个唤醒。 */
  waiters: Set<() => void>;
  /** 父会话 subagent 行号（ZCode subagent 镜像事件的行）；终态据此精确更新。 */
  subagentRowId?: number;
}

/** metadata.json 的终态字段（ZCode `SubagentRunMetadata` 的 Vela 子集）。 */
interface SubagentRunMetadata {
  agentId: string;
  executionId: string;
  agentType: string;
  description: string;
  parentSessionId: string;
  parentToolCallId: string;
  childSessionId: string;
  status: "running" | "completed" | "failed" | "killed";
  startedAt: number;
  endedAt?: number;
  error?: string;
}

export class SubagentService implements SubagentPort {
  private readonly tasks = new Map<string, TaskRecord>();
  private readonly completionListeners = new Set<
    (notification: SubagentCompletionNotification) => void
  >();
  private runtime: SubagentRuntimeHost | null = null;
  private closed = false;

  constructor(private readonly deps: SubagentServiceDeps) {}

  /**
   * 绑定执行 runtime。
   *
   * 装配层存在构造环：runtime 的 deps 需要本服务（Agent 工具注入），
   * 本服务执行 child turn 又需要 runtime。ZCode 同样是 runtime 工厂互相
   * 引用——Vela 用装配后立刻 bind 打破环，bind 之前不可能有 Agent 调用
   * （renderer 还没连上）。
   */
  bindRuntime(runtime: SubagentRuntimeHost): void {
    this.runtime = runtime;
  }

  async start(
    request: SubagentRunRequest,
    options?: SubagentRunOptions,
  ): Promise<SubagentIdentity> {
    if (this.closed) throw new Error("subagent.service-closed");
    if (!this.runtime) throw new Error("subagent.runtime-not-bound");

    const parent = this.deps.sessions.findById(request.parentSessionId);
    if (!parent) throw new Error("subagent.parent-missing");
    if (!parent.model) throw new Error("subagent.parent-model-missing");
    // profile 来源：内置 + 用户 + 项目（只含启用项）。取不到项目根时传 null，
    // 服务只扫内置与用户级——与设置页未选项目时的视图一致。
    const projectRoot = request.workingDirectory?.trim() || null;
    const candidates = this.deps.listProfiles
      ? [...(await this.deps.listProfiles(projectRoot))]
      : undefined;
    if (this.closed) throw new Error("subagent.service-closed");
    options?.signal?.throwIfAborted();
    const profile = resolveAgentProfile(request.agentType, candidates);
    if (profile.disallowedTools?.some(name => name !== "*" && !/^[\w-]+$/u.test(name))) {
      throw new Error(`子智能体「${profile.name}」的禁用工具规则无法执行。请把 disallowedTools 改为完整工具名，或用 * 禁用全部工具。`);
    }

    // ZCode createSubagentLifecycle：agentId = agent_<uuid>，
    // executionId = crypto.randomUUID()，输出目录按 父会话/agentId 分两层。
    const agentId = createId("agent");
    const executionId = randomUUID();
    const agentOutputDir = join(
      this.deps.agentsDir,
      request.parentSessionId,
      agentId,
    );
    const metadataFile = join(agentOutputDir, "metadata.json");
    const outputFile = join(agentOutputDir, "output.txt");

    // child 是真实 session：标题 = description。模型优先用 profile 的覆盖
    // （ZCode childSelection：子智能体可指定自己的模型），缺席才继承父会话；
    // 权限模式优先 profile 声明（设置页「权限模式」项，审计 TOP 2 已接通），
    // 缺席继承父行——request.permissionMode 只是工具层提示值，父行/profile 才是权威。
    const child = this.deps.sessions.create({
      projectId: parent.projectId,
      title: request.description,
      model: profile.modelSelection ?? parent.model,
      sessionKind: "subagent_child",
      parentSessionId: parent.id,
      permissionMode: profile.permissionMode ?? parent.permissionMode,
    });
    mkdirSync(agentOutputDir, { recursive: true });

    const startedAt = Date.now();
    this.writeMetadata({
      agentId,
      executionId,
      agentType: profile.name,
      description: request.description,
      parentSessionId: request.parentSessionId,
      parentToolCallId: request.parentToolCallId,
      childSessionId: child.id,
      status: "running",
      startedAt,
    });

    const record: TaskRecord = {
      parentSessionId: request.parentSessionId,
      parentToolCallId: request.parentToolCallId,
      profileName: profile.name,
      toolAllowlist: profileToolAllowlist(profile),
      disallowedTools: profile.disallowedTools,
      ...(profile.maxTurns ? { maxTurns: profile.maxTurns } : {}),
      agentOutputDir,
      metadataFile,
      waiters: new Set(),
      snapshot: {
        taskId: agentId,
        executionId,
        agentId,
        agentType: profile.name,
        description: request.description,
        status: "running",
        startedAt: new Date(startedAt).toISOString(),
        childSessionId: child.id,
        parentToolCallId: request.parentToolCallId,
        outputFile,
      },
    };
    this.tasks.set(agentId, record);

    // 父会话写 subagent 行（ZCode 把 subagent 镜像事件进事件日志，投影成独立行）。
    // 与 Agent 工具行靠 parentToolCallId 配对；终态由 finishTask 按 rowId 更新。
    const subagentRowId = this.runtime?.recordSubagentRow({
      parentSessionId: request.parentSessionId,
      parentToolCallId: request.parentToolCallId,
      subagentType: profile.name,
      status: "running",
      summaryText: request.description,
      childSessionId: child.id,
      startedAt,
      // 活动胶囊的停止按钮靠这两个值：taskId 是 agentId，
      // executionId 防止迟到 Stop 停掉重新执行的同一 agentId。
      stopControl: { taskId: agentId, executionId },
    });
    if (subagentRowId !== undefined && subagentRowId !== null) {
      record.subagentRowId = subagentRowId;
    }

    const identity: SubagentIdentity = {
      agentId,
      childSessionId: child.id,
      outputFile,
      executionId,
    };
    options?.onChildSessionReady?.(identity);

    // 后台执行：不 await，立即返回身份（ZCode alwaysBackground start 语义）。
    // 父 turn 的 signal **不**转发——后台子代理不随父回合死（ZCode 转后台后
    // 解除转发；Vela 恒为后台，因此从不建立转发）。停止走 stopTask/close。
    void this.runChild(record, request, profile.systemPrompt).catch(
      (error: unknown) => {
        this.finishTask(agentId, "failed", {
          error:
            error instanceof Error
              ? error.message
              : String(error) || "Unknown error",
        });
      },
    );

    return identity;
  }

  /** 跑完整 child turn，按会话终态收口（ZCode runAgentToCompletion 的 Vela 版）。 */
  private async runChild(
    record: TaskRecord,
    request: SubagentRunRequest,
    systemPrompt: string,
  ): Promise<void> {
    const childSessionId = record.snapshot.childSessionId as string;
    // 工具面按**启动时解析到的那份 profile**取，不在这里重新解析：
    // 自定义 profile 的 allowlist 来自磁盘，重新解析需要候选集，
    // 而 runChild 拿不到（且中途改文件不该影响已经在跑的子代理）。
    const allow = record.toolAllowlist;

    await this.runtime?.startTurn(
      childSessionId,
      request.prompt,
      undefined,
      {
        systemPromptAppend: systemPrompt,
        ...(allow ? { allowToolNames: allow } : {}),
        disallowToolNames: record.disallowedTools,
        ...(record.maxTurns ? { maxSteps: record.maxTurns } : {}),
        // 审批代理到父会话时需要的归属信息（ZCode `deriveChildClientPorts`
        // 的 context）：parentSessionId 由 runtime 从会话行读，这里只给
        // "是谁派的、派的哪次调用"。
        subagentInteraction: {
          agentId: record.snapshot.agentId,
          agentType: record.profileName,
          description: record.snapshot.description,
          parentToolCallId: record.parentToolCallId,
        },
      },
    );
    if (!this.runtime) throw new Error("subagent.runtime-not-bound");

    // 轮次 settle 后按 child 会话的 phase 判终态（与 ZCode
    // childHasTerminalOutcome 同判据的三个投影）：
    //   completedSuccess→completed，error→failed，
    //   completedInterrupted→killed（停止者由 stoppedBy 表达）。
    const session = this.deps.sessions.findById(childSessionId);
    switch (session?.phase) {
      case "completedSuccess": {
        const result = this.collectChildReport(childSessionId);
        this.writeOutput(record, result);
        this.finishTask(record.snapshot.taskId, "completed", { result });
        break;
      }
      case "error": {
        const lastError = this.deps.sessions.readLastError(childSessionId);
        this.finishTask(record.snapshot.taskId, "failed", {
          error: lastError?.message?.trim() || "Unknown error",
        });
        break;
      }
      default: {
        this.finishTask(record.snapshot.taskId, "killed", {
          stoppedBy: record.stoppedBy ?? "model",
        });
      }
    }
  }

  /** 最终报告 = child 会话最后一条已完成的 assistant 正文（ZCode resolveSubagentReport）。 */
  private collectChildReport(childSessionId: string): string {
    const rows = this.deps.sessions.readRows(childSessionId);
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const row = rows[i];
      if (!row || row.kind !== "assistantText") continue;
      const text = (row as AssistantTextRow).text.trim();
      if (text) return text;
    }
    return "(Subagent completed but returned no output.)";
  }

  private finishTask(
    taskId: string,
    status: "completed" | "failed" | "killed",
    fields: { result?: string; error?: string; stoppedBy?: "user" | "model" },
  ): void {
    const task = this.tasks.get(taskId);
    if (!task || task.snapshot.status !== "running") return;
    const stoppedBy = status === "killed" ? fields.stoppedBy : undefined;
    const error = fields.error;
    const result = status === "completed" ? fields.result : undefined;
    const completedAt = Date.now();

    task.snapshot = {
      ...task.snapshot,
      status,
      completedAt: new Date(completedAt).toISOString(),
      ...(result !== undefined ? { result } : {}),
      ...(error !== undefined ? { error } : {}),
    };
    this.writeMetadata(
      {
        agentId: taskId,
        executionId: task.snapshot.executionId,
        agentType: task.profileName,
        description: task.snapshot.description,
        parentSessionId: task.parentSessionId,
        parentToolCallId: task.parentToolCallId,
        childSessionId: task.snapshot.childSessionId ?? "",
        status,
        startedAt: Date.parse(task.snapshot.startedAt),
        endedAt: completedAt,
        ...(error !== undefined ? { error } : {}),
      },
      task.metadataFile,
    );

    // 通知文本照 ZCode `formatLocalAgentTaskNotification`：summary 措辞
    // （finished / failed: <原因> / was stopped by …）来自同一份终态输入。
    const summary = `Agent "${task.snapshot.description}" ${formatLocalAgentOutcome({
      status,
      ...(error !== undefined ? { error } : {}),
      ...(stoppedBy !== undefined ? { stoppedBy } : {}),
    })}`;

    // 更新父会话 subagent 行终态（ZCode 镜像事件把 subagent 行翻成终态）。
    // status 映射：completed→success / failed→failed / killed→cancelled。
    if (task.subagentRowId !== undefined) {
      const rowStatus =
        status === "completed"
          ? "success"
          : status === "failed"
            ? "failed"
            : "cancelled";
      this.runtime?.updateSubagentRow({
        parentSessionId: task.parentSessionId,
        rowId: task.subagentRowId,
        status: rowStatus,
        summaryText: summary,
        endedAt: completedAt,
      });
    }

    const text = formatLocalAgentTaskNotification({
      taskId,
      toolUseId: task.parentToolCallId,
      status,
      description: task.snapshot.description,
      summary,
      outputFile: task.snapshot.outputFile ?? "",
      ...(result !== undefined ? { result } : {}),
    });
    const notification: SubagentCompletionNotification = {
      taskId,
      parentSessionId: task.parentSessionId,
      toolUseId: task.parentToolCallId,
      status,
      text,
      result: task.snapshot,
    };
    for (const wake of [...task.waiters]) wake();
    task.waiters.clear();
    for (const listener of [...this.completionListeners]) listener(notification);
  }

  /**
   * 停止一个后台子代理（ZCode stopSubagentTask：只停"自己观察到的执行代次"）。
   *
   * 不立即写终态——abort 后轮次还要收尾（行、phase），`runChild` 的 settle
   * 才是唯一 finish 点；这里只记录停止者并 `runtime.cancel`。
   */
  async stopTask(
    taskId: string,
    options?: SubagentStopOptions,
  ): Promise<SubagentTaskSnapshot | undefined> {
    const task = this.tasks.get(taskId);
    if (!task) return undefined;
    if (
      options?.expectedExecutionId &&
      options.expectedExecutionId !== task.snapshot.executionId
    ) {
      return task.snapshot;
    }
    if (task.snapshot.status !== "running") return task.snapshot;
    task.stoppedBy = options?.initiator ?? "user";
    if (task.snapshot.childSessionId && this.runtime) {
      this.runtime.cancel(task.snapshot.childSessionId);
    } else {
      this.finishTask(taskId, "killed", { stoppedBy: task.stoppedBy });
    }
    return { ...task.snapshot };
  }

  async getTask(taskId: string): Promise<SubagentTaskSnapshot | undefined> {
    return this.tasks.get(taskId)?.snapshot;
  }

  async waitForTask(
    taskId: string,
    options?: { signal?: AbortSignal },
  ): Promise<SubagentTaskSnapshot | undefined> {
    const task = this.tasks.get(taskId);
    if (!task) return undefined;
    if (task.snapshot.status !== "running") return task.snapshot;
    await new Promise<void>((resolve) => {
      const wake = (): void => {
        options?.signal?.removeEventListener("abort", wake);
        resolve();
      };
      task.waiters.add(wake);
      options?.signal?.addEventListener("abort", wake, { once: true });
    });
    return this.tasks.get(taskId)?.snapshot;
  }

  onCompletion(
    listener: (notification: SubagentCompletionNotification) => void,
  ): () => void {
    this.completionListeners.add(listener);
    return () => this.completionListeners.delete(listener);
  }

  async close(): Promise<void> {
    this.closed = true;
    this.completionListeners.clear();
    const pending = [];
    // 子代理轮次会写入终态，等待收尾后 Host 才能关闭数据库。
    for (const task of this.tasks.values()) {
      if (task.snapshot.status !== "running") continue;
      pending.push(this.waitForTask(task.snapshot.taskId));
      task.stoppedBy = "model";
      if (task.snapshot.childSessionId && this.runtime) {
        this.runtime.cancel(task.snapshot.childSessionId);
      } else {
        this.finishTask(task.snapshot.taskId, "killed", { stoppedBy: "model" });
      }
    }
    await Promise.all(pending);
  }

  private writeMetadata(
    metadata: SubagentRunMetadata,
    file = join(
      this.deps.agentsDir,
      metadata.parentSessionId,
      metadata.agentId,
      "metadata.json",
    ),
  ): void {
    try {
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, JSON.stringify(metadata, null, 2), "utf8");
    } catch {
      // 输出文件是旁路事实（ZCode journal 同定位）：写失败不能反过来杀死子代理执行。
    }
  }

  private writeOutput(record: TaskRecord, result: string): void {
    try {
      writeFileSync(record.snapshot.outputFile ?? "", result, "utf8");
    } catch {
      // 同上：不反噬执行。
    }
  }
}
