import type {
  ApprovalInboxSnapshot,
  BackgroundBashJob,
  PendingApprovalRef,
  ChatAttachmentRef,
  ConversationRow,
  InputRouting,
  PendingInteraction,
  PermissionUpdate,
  ModelSelection,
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
  SubagentProjectionState,
  TodoItem,
  GoalState,
} from "@vela/shared";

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
  directoryStatus: "loading" | "ready" | "error";
  /**
   * 冷启动目录加载与上次落位恢复是否完成。完成前不挂载工作台，
   * 避免先闪一帧无项目/草稿页再跳到恢复的会话（开屏页面闪现）。
   */
  initialRestoreComplete: boolean;
  approvalInbox: ApprovalInboxSnapshot | null;
  selectedApproval: (PendingApprovalRef & { activationId?: string }) | null;
  displayedApproval: WorkbenchState["selectedApproval"];
  providers: ProviderView[];
  providersLoaded: boolean;
  /**
   * 各项目桶内即时会话位（仅本窗口内草稿/会话互切的即时状态）。
   * 跨工作区导航不再读它自动恢复历史任务，落位真相在 Host 选择记录。
   */
  activeSessionByProject: Record<string, string | null>;
  /** 首选模型偏好（Host 持久化，审计 A2）：向导选用后记住，草稿默认模型兜底源之一。 */
  preferredModel: ModelSelection | null;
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
  /** 运行中追加的输入，由 Host 持久化并投影到界面。 */
  queue: QueueState;
  /** 会话任务清单（TodoWrite 整体替换）。 */
  todos: TodoItem[];
  /**
   * 子智能体运行态投影（ZCode `SubagentProjectionState`）。
   *
   * 与 `subagent` 行分工：行是"发生过什么"（随历史折叠），投影是"现在有几个在跑"
   * —— composer 状态胶囊、右侧子会话 tab 回收、打开子会话入口都读它。
   */
  subagents: SubagentProjectionState;
  backgroundWorks: BackgroundBashJob[];
  /** 会话目标投影（`/goal`；`null` = 没有目标）。横幅读它，不单独拉取。 */
  goal: GoalState | null;
  /** 正在编辑的队列项（ZCode 编辑锁的 Vela 单窗口简化）：发送 = 原地替换。 */
  queueEditing: { sessionId: string; queueItemId: string; text: string } | null;
  revision: number;
  /** 已收到的最大 seq，用于检测 delta 断档。 */
  seq: number;

  // UI
  /**
   * 按作用域隔离的 composer 草稿：`session:<id>` / `draft:<projectId>`。
   * 不能再用一个全局字符串——切任务时旧文本会被带进新任务并被误发送。
   */
  composerDrafts: Record<string, string>;
  /** 正在提交的作用域。原文保留到 Host 接纳，新的输入立即解除占用。 */
  submittingDraftScope: string | null;
  errorMessage: string | null;
  loadingSessions: boolean;
  /** 正在向前补拉历史（ZCode `loadingOlder`）；分页单飞。 */
  loadingOlder: boolean;
  /** 已有会话但快照尚未到达。加载中不能渲染草稿问候。 */
  sessionLoading: boolean;
  /**
   * 草稿焦点版本（照 ZCode `draftFocusVersion` nonce）：每次新建任务递增，
   * Composer 监听它补一次聚焦——覆盖「草稿态重复点新建」（project/session 未变，
   * scope effect 不触发）的场景。
   */
  draftFocusVersion: number;
  /**
   * 侧边面板收起请求版本（照 ZCode 新建任务时 `setIsSidePaneCollapsed(true)`）：
   * Workbench 监听它递增时收起面板——新建是全局动作（多入口），状态所有权仍归
   * Workbench 的 side-pane hook，store 只发意图信号，不持有面板状态。
   */
  sidePaneCollapseRequestVersion: number;
  /**
   * 回到对话主视图请求版本（照 ZCode `showChatMainView()` 的等价信号）：
   * 侧栏点任务 / 新建任务 / 切项目 / 打开审批卡都属导航意图，主视图状态归
   * Workbench 的 `useWorkspaceMainView`，store 只递增此 nonce 广播意图，
   * 钩子监听后把插件市场主视图关回 chat——否则新选中的会话会被市场页盖住。
   */
  chatFocusRequestVersion: number;
  /**
   * 命令中心定位高亮（照 ZCode `task-search-result-highlight`）：命令中心选中会话后
   * 侧栏目标行闪 1.2s；结构是 {sessionId, nonce}，nonce 递增保证同会话重复定位也重播。
   * 侧栏点选不写此值（只有搜索定位写），普通切换无高亮。
   */
  highlightedSession: { sessionId: string; nonce: number } | null;
  /** 命令中心定位后写高亮意图（nonce 递增）；普通侧栏点击不写。 */
  highlightSession(sessionId: string): void;
  /** 会话订阅失败 / 首帧超时；非空时替换内容区并给重试入口。 */
  sessionLoadError: string | null;
  /** 草稿页（尚无会话）选中的模型；首次发送建会话时消费。 */
  draftModel: ModelSelection | null;
  /** 草稿页选中的权限模式；首次发送建会话后由 patch 落库。 */
  draftPermissionMode: SessionPermissionMode | null;
}

export interface WorkbenchActions {
  setConnected(connected: boolean): void;
  /** RPC 连接已关闭（Host 进程死亡 / 传输断开）：亮断线徽标 + 活跃会话换断线面板。 */
  peerDisconnected(): void;
  loadAppInfo(): Promise<void>;

  loadProjects(): Promise<void>;
  /** 启动/刷新恢复 Host 记的上次落位（仅一次）；目录刷新不走这里。 */
  restoreInitialSelection(): Promise<void>;
  loadProviders(): Promise<void>;
  /** 记住首选模型并落 Host 持久化（审计 A2；null = 清除偏好）。 */
  rememberPreferredModel(model: ModelSelection | null): Promise<void>;
  chooseModel(model: ModelSelection, target?: { sessionId: string | null; projectId: string | null }): Promise<boolean>;
  waitForModelSelection(sessionId: string): Promise<boolean>;
  /** 保存 Provider 配置。密钥为空字符串表示"保留现有密钥"。 */
  saveProvider(input: {
    /** 缺省表示新建自定义 Provider；由服务端派生唯一 id。 */
    id?: string;
    name: string;
    kind: ProviderView["kind"];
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

  /** 只同步目录，用户选择与首发落位各自持有导航代次。 */
  loadSessions(): Promise<void>;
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
  /** 广播「回对话」意图（递增 chatFocusRequestVersion）；纯主视图切换，不碰会话投影。 */
  requestChatFocus(): void;
  selectApproval(sessionId: string, interactionId: string, activationId?: string): Promise<"selected" | "expired" | "retry" | "superseded">;
  /** 重新订阅当前会话并重新拉快照（会话加载失败面板的「重试」）。 */
  retrySessionSubscription(): Promise<void>;
  removeSession(sessionId: string): Promise<void>;
  /** 重命名 / 归档 / 置顶 / 标记未读；归档后从侧栏列表移除，当前会话被归档时自动选下一条。 */
  patchSession(input: {
    sessionId: string;
    title?: string;
    archived?: boolean;
    pinned?: boolean;
    /** 完整选择（含 options.reasoningLevel）；与服务契约 `ModelSelection` 同形。 */
    model?: ModelSelection | null;
    permissionMode?: SessionPermissionMode;
    unread?: boolean;
  }): Promise<void>;
  /** 手动压缩当前会话上下文（`/compact`）；返回是否真正执行。 */
  compactSession(): Promise<boolean>;
  /**
   * 目标控制（照 ZCode `session/goal` 的 pause/resume/clear 入口）：
   * 目标胶囊的暂停/恢复/清除按钮走这里；运行中除 pause 外由 Host 拒绝。
   */
  goalSession(action: "pause" | "resume" | "clear"): Promise<void>;
  /** 修改当前会话的模型 / 权限模式；服务端返回的会话整体替换本地条目。 */
  patchActiveSession(patch: {
    /** 带 options.reasoningLevel 的完整选择（composer 推理档位控件写回）。 */
    model?: ModelSelection;
    permissionMode?: SessionPermissionMode;
  }): Promise<void>;

  sendMessage(
    text: string,
    options?: {
      requestedDelivery?: "startNow" | "queue";
      /** 只投递到发起命令的会话。无消息行的控制命令在输入框给出结果。 */
      onCommandResult?: (result: import("@vela/shared").AgentSendResult) => void;
      /** 已由附件服务落盘的引用（composer 上传完成后冻结传入）。 */
      attachments?: ChatAttachmentRef[];
    },
  ): Promise<boolean>;
  cancelRun(): Promise<void>;
  /**
   * 停止一个后台子智能体（ZCode `stopSubagent` 命令）。
   *
   * 参数来自投影 `subagents.running[].stopControl`，`executionId` 阻止迟到
   * 请求停掉恢复后的新执行。返回 false = 代次过期 / 已结束（非错误）。
   */
  stopSubagent(taskId: string, executionId: string): Promise<boolean>;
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
    optionId?: import("@vela/shared").PermissionOptionId;
    /** "本会话始终允许"：裁决仍是 allow，规则由 Host 的 broker 记住。 */
    sessionPermissionUpdates?: PermissionUpdate[];
  }): Promise<void>;

  setComposerText(text: string): void;
  setDraftModel(model: ModelSelection | null): void;
  setDraftPermissionMode(mode: SessionPermissionMode | null): void;
  clearError(): void;
  setError(message: string): void;

  /** 窗口卸载时释放全部会话订阅（普通切会话由 SessionDataLayer keep-warm 接管）。 */
  disposeSubscription(): void;
}
