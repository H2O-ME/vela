import type {
  ChatAttachmentRef,
  ConversationRow,
  InputRouting,
  PendingInteraction,
  PermissionUpdate,
  Project,
  ProjectChange,
  ProviderChange,
  ProviderModel,
  ProviderView,
  QueueState,
  Session,
  SessionChange,
  SessionControl,
  SessionMetaState,
  SessionPermissionMode,
  SessionUsageState,
  TodoItem,
  WorkflowEvent,
  WorkflowRunStatus,
} from "@vela/shared";

/**
 * workflow run 的进度投影（ZCode 无桌面端 workflow UI 可对齐，
 * 按事件流最小投影设计；权威状态以 Host 快照为准）。
 */
export interface WorkflowRunProgress {
  kind: string;
  phase: string | null;
  runId: string;
  /** 父会话 id：胶囊只在发起它的会话里渲染（快照 sessionId 可选，老数据缺省）。 */
  sessionId?: string;
  status: WorkflowRunStatus;
  task: string;
}

/** `IAppService.info()` 的投影；`dataDir` 为 null 表示 Host 没有可展示的数据目录。 */
export interface AppInfo {
  version: string;
  platform: string;
  dataDir: string | null;
}

/**
 * 工作台状态。
 *
 * 数据流严格单向：RPC → store → 组件。组件永远不直接修改会话内容，
 * 只通过 service 发意图，然后等 store 被推送更新。
 * 这样"界面上看到的"与"服务端权威状态"不会分叉——分叉是这类应用最难查的 bug。
 *
 * 投影形状照 ZCode `zcode-protocol-v4`：
 * - 内容面是 `rows`（有界尾部窗口）+ `totalCount` / `firstRowId`；
 * - 状态面是 `control` / `meta` / `usage` / `pendingInteractions`；
 * - 两者都随 `state.updated` 键级整体替换，绝不深合并。
 *
 * 为什么不用 TanStack Query：会话内容是长连接增量流（snapshot + delta），
 * 不是可缓存的请求/响应。Query 仍然适合 settings / provider 列表这类真正的请求/响应。
 */
export interface WorkbenchState {
  // 连接
  connected: boolean;
  /** 应用版本 / 平台 / 数据目录；设置页「常规」读取，唯一来源是 Host 的 app.info。 */
  appInfo: AppInfo | null;

  // 数据
  projects: Project[];
  sessions: Session[];
  providers: ProviderView[];
  activeProjectId: string | null;
  activeSessionId: string | null;

  // 当前会话的投影（B 区）
  rows: ConversationRow[];
  totalCount: number;
  firstRowId: number | null;
  /** 行日志代际；数据层用它拒绝跨代拼接 loadOlder 结果。 */
  logEpoch: string;

  // 当前会话的投影（A 区）
  control: SessionControl;
  meta: SessionMetaState;
  usage: SessionUsageState;
  pendingInteractions: PendingInteraction[];
  /** Host 权威输入路由：运行中提交是 enqueue，空闲是 startNow。 */
  inputRouting: InputRouting;
  /** 运行中追加的输入（Host 内存队列，不落库）。 */
  queue: QueueState;
  /** 会话任务清单（TodoWrite 整体替换）。 */
  todos: TodoItem[];
  /** 正在编辑的队列项（ZCode 编辑锁的 Vela 单窗口简化）：发送 = 原地替换。 */
  queueEditing: { queueItemId: string } | null;
  revision: number;
  /** 已收到的最大 seq，用于检测 delta 断档。 */
  seq: number;

  // UI
  /**
   * 按作用域隔离的 composer 草稿：`session:<id>` / `draft:<projectId>`。
   * 不能再用一个全局字符串——切任务时旧文本会被带进新任务并被误发送。
   */
  composerDrafts: Record<string, string>;
  errorMessage: string | null;
  loadingSessions: boolean;
  /** 正在向前补拉历史（ZCode `loadingOlder`）；分页单飞。 */
  loadingOlder: boolean;
  /** 已有会话但快照尚未到达。加载中不能渲染草稿问候。 */
  sessionLoading: boolean;
  /** 会话订阅失败 / 首帧超时；非空时替换内容区并给重试入口。 */
  sessionLoadError: string | null;
  /** 草稿页（尚无会话）选中的模型；首次发送建会话时消费。 */
  draftModel: { providerId: string; modelId: string } | null;
  /** 草稿页选中的权限模式；首次发送建会话后由 patch 落库。 */
  draftPermissionMode: SessionPermissionMode | null;

  // workflow（expert 线；进度是事件流投影，权威在 Host 的快照）
  /** 最近一次 run 的进度投影；null = 无可见 run 或已手动关闭。 */
  workflowRun: WorkflowRunProgress | null;
  /** 事件尾（popover 渲染用，最多保留 30 条）。 */
  workflowEvents: WorkflowEvent[];
  /** 手动关闭的 runId：其后续事件不再重建胶囊；新 run 会清掉它。 */
  workflowDismissedRunId: string | null;
}

export interface WorkbenchActions {
  setConnected(connected: boolean): void;
  /** RPC 连接已关闭（Host 进程死亡 / 传输断开）：亮断线徽标 + 活跃会话换断线面板。 */
  peerDisconnected(): void;
  loadAppInfo(): Promise<void>;

  loadProjects(): Promise<void>;
  loadProviders(): Promise<void>;
  /** 保存 Provider 配置。密钥为空字符串表示"保留现有密钥"。 */
  saveProvider(input: {
    /** 缺省表示新建自定义 Provider；由服务端派生唯一 id。 */
    id?: string;
    name: string;
    kind: string;
    baseUrl: string | null;
    apiKey?: string;
    models?: ProviderModel[];
    enabled?: boolean;
  }): Promise<ProviderView>;
  removeProvider(providerId: string): Promise<void>;
  addProject(rootPath: string): Promise<void>;
  selectProject(projectId: string): Promise<void>;
  updateProject(input: {
    projectId: string;
    name?: string;
    pinned?: boolean;
  }): Promise<void>;
  removeProject(projectId: string): Promise<void>;

  /**
   * 刷新会话列表。`preferredSessionId` 用于 createSession：新会话必须优先于
   * 「项目第一条会话」被补选，否则创建瞬间会先闪进旧会话并白建一次订阅。
   */
  loadSessions(preferredSessionId?: string): Promise<void>;
  /**
   * 应用服务端推送的会话变更（ZCode 侧栏任务列表的 Vela 对应物）：
   * 自动标题、阶段变化、归档与删除都从这条事件进入 `sessions` 列表。
   */
  applySessionChange(change: SessionChange): void;
  /** 应用服务端推送的项目变更（add / update / 软删除）。 */
  applyProjectChange(change: ProjectChange): void;
  /** 应用服务端推送的 Provider 变更（upsert / remove）。 */
  applyProviderChange(change: ProviderChange): void;
  /**
   * 进入新任务草稿态，不写库（对齐 ZCode deferred draft task）。
   *
   * 首次发送时由 sendMessage 调 `createSession` 落任务行；传 projectId 可跨项目
   * 新开草稿，沿用该项目最近一条任务或当前任务的模型/权限。
   */
  startNewTask(projectId?: string): Promise<void>;
  /** 创建并选中会话；草稿页首发时由 sendMessage 调用，返回新会话 id（失败为 null）。 */
  createSession(): Promise<string | null>;
  selectSession(sessionId: string): Promise<void>;
  /** 重新订阅当前会话并重新拉快照（会话加载失败面板的「重试」）。 */
  retrySessionSubscription(): Promise<void>;
  removeSession(sessionId: string): Promise<void>;
  /** 重命名 / 归档 / 标记未读；归档后从侧栏列表移除，当前会话被归档时自动选下一条。 */
  patchSession(input: {
    sessionId: string;
    title?: string;
    archived?: boolean;
    model?: { providerId: string; modelId: string } | null;
    permissionMode?: SessionPermissionMode;
    unread?: boolean;
  }): Promise<void>;
  /** 手动压缩当前会话上下文（`/compact`）；返回是否真正执行。 */
  compactSession(): Promise<boolean>;
  /** 修改当前会话的模型 / 权限模式；服务端返回的会话整体替换本地条目。 */
  patchActiveSession(patch: {
    model?: { providerId: string; modelId: string };
    permissionMode?: SessionPermissionMode;
  }): Promise<void>;

  // workflow（expert 线）：所有动作都只是意图，权威快照在 Host 的 NodeWorkflowStore。
  /** 用当前会话启动一次 expert workflow；无活跃会话或任务为空时返回 false。 */
  startExpertWorkflow(task: string): Promise<boolean>;
  /** 读一次快照并投影（`/expert status`；缺省取最近一次 run）。 */
  refreshWorkflowStatus(runId?: string): Promise<void>;
  cancelWorkflow(runId?: string): Promise<void>;
  retryWorkflow(runId?: string): Promise<void>;
  resumeWorkflow(runId?: string): Promise<void>;
  /** 手动关闭胶囊；该 run 的后续事件不再重建投影。 */
  dismissWorkflow(): void;
  /** 应用服务端推送的 workflow 事件（进度投影的唯一增量通道）。 */
  applyWorkflowEvent(event: WorkflowEvent): void;

  sendMessage(
    text: string,
    options?: {
      requestedDelivery?: "startNow" | "queue";
      /** 已由附件服务落盘的引用（composer 上传完成后冻结传入）。 */
      attachments?: ChatAttachmentRef[];
    },
  ): Promise<boolean>;
  cancelRun(): Promise<void>;
  /**
   * 向上补拉一页历史（ZCode loadOlder）：单飞、epoch/游标校验都在会话数据层。
   * 时间线滚到顶部时触发；失败不进错误态（query 只读可重发）。
   */
  loadOlder(): Promise<void>;
  /** 删除队列项（ZCode deleteQueueItem）。 */
  removeQueuedItem(queueItemId: string): Promise<void>;
  /** 原地替换队列项文本（ZCode editQueueItem）。 */
  editQueuedItem(queueItemId: string, text: string): Promise<void>;
  /** 重排队列项（ZCode reorderQueueItem：beforeQueueItemId=null 移到队尾）。 */
  reorderQueuedItem(
    queueItemId: string,
    beforeQueueItemId: string | null,
  ): Promise<void>;
  /** 进入队列项编辑态：文本进 composer，发送时原地替换而不是新发送。 */
  startQueueEdit(queueItemId: string, text: string): void;
  cancelQueueEdit(): void;
  /** 立即发送队列项（ZCode sendQueuedNow，会先停止当前 turn）。 */
  sendQueuedNow(queueItemId: string): Promise<void>;
  /** 继续暂停的队列（ZCode setAutoDrain(true)；idle 时立即消费队首）。 */
  resumeQueue(): Promise<void>;
  respondPermission(input: {
    interactionId: string;
    decision: "allow" | "deny";
    /** "本会话始终允许"：裁决仍是 allow，规则由 Host 的 broker 记住。 */
    sessionPermissionUpdates?: PermissionUpdate[];
  }): Promise<void>;

  setComposerText(text: string): void;
  setDraftModel(model: { providerId: string; modelId: string } | null): void;
  setDraftPermissionMode(mode: SessionPermissionMode | null): void;
  clearError(): void;
  setError(message: string): void;

  /** 窗口卸载时释放全部会话订阅（普通切会话由 SessionDataLayer keep-warm 接管）。 */
  disposeSubscription(): void;
}
