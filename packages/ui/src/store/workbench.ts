import { create } from "zustand";
import type { IDisposable } from "@vela/rpc";
import type {
  ConversationFrame,
  ConversationRow,
  DeltaOp,
  PendingInteraction,
  PermissionUpdate,
  Project,
  ProviderView,
  Session,
  SessionControl,
  SessionMetaState,
  SessionPermissionMode,
  SessionUsageState,
} from "@vela/shared";
import { emptySessionUsage } from "@vela/shared";
import type { ServiceAccess } from "@vela/client";
import { t } from "../i18n/messages.js";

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

/** 客户端投影切片：applyDelta 的输入与输出，便于纯函数测试。 */
interface ProjectionState {
  rows: ConversationRow[];
  totalCount: number;
  firstRowId: number | null;
  control: SessionControl;
  meta: SessionMetaState;
  usage: SessionUsageState;
  pendingInteractions: PendingInteraction[];
  revision: number;
}

export const EMPTY_CONTROL: SessionControl = {
  phase: "draft",
  sessionEnded: false,
  canStop: false,
  stopState: "idle",
  stopTargetKind: "unknown",
  lastError: null,
};

const EMPTY_META: SessionMetaState = { title: "", titleSource: "default" };

export interface WorkbenchState {
  // 连接
  connected: boolean;
  appVersion: string | null;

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

  // 当前会话的投影（A 区）
  control: SessionControl;
  meta: SessionMetaState;
  usage: SessionUsageState;
  pendingInteractions: PendingInteraction[];
  revision: number;
  /** 已收到的最大 seq，用于检测 delta 断档。 */
  seq: number;

  // UI
  composerText: string;
  errorMessage: string | null;
  loadingSessions: boolean;
}

export interface WorkbenchActions {
  setConnected(connected: boolean): void;
  setAppVersion(version: string): void;

  loadProjects(): Promise<void>;
  loadProviders(): Promise<void>;
  /** 保存 Provider 配置。密钥为空字符串表示"保留现有密钥"。 */
  saveProvider(input: {
    id: string;
    name: string;
    kind: string;
    baseUrl: string | null;
    apiKey?: string;
  }): Promise<void>;
  addProject(rootPath: string): Promise<void>;
  selectProject(projectId: string): Promise<void>;

  loadSessions(projectId: string): Promise<void>;
  createSession(): Promise<void>;
  selectSession(sessionId: string): Promise<void>;
  removeSession(sessionId: string): Promise<void>;
  /** 修改当前会话的模型 / 权限模式；服务端返回的会话整体替换本地条目。 */
  patchActiveSession(patch: {
    model?: { providerId: string; modelId: string };
    permissionMode?: SessionPermissionMode;
  }): Promise<void>;

  sendMessage(text: string): Promise<void>;
  cancelRun(): Promise<void>;
  respondPermission(input: {
    interactionId: string;
    decision: "allow" | "deny";
    /** "本会话始终允许"：裁决仍是 allow，规则由 Host 的 broker 记住。 */
    sessionPermissionUpdates?: PermissionUpdate[];
  }): Promise<void>;

  setComposerText(text: string): void;
  clearError(): void;
  setError(message: string): void;

  applyFrame(frame: ConversationFrame): void;
  /** 释放当前会话的事件订阅。由 StoreProvider 在卸载时调用。 */
  disposeSubscription(): void;
}

const EMPTY_ROWS: ConversationRow[] = [];

/**
 * 服务访问器：由 StoreProvider 注入一次。
 *
 * 与 ZCode 的差异：ZCode 把 `broadcastService` 这类依赖通过 props 传进
 * `StoreProvider`，Vela 同理——只是这里注入的是整个服务访问器。
 * 不再用模块级 `clientRef` 单例：那会让测试无法注入替身，
 * 也让 HMR 下的旧实例无法判定。
 */
let serviceAccess: ServiceAccess | null = null;

export function setServiceAccess(access: ServiceAccess | null): void {
  serviceAccess = access;
}

function requireServices(): ServiceAccess {
  if (!serviceAccess) throw new Error("Vela services are not initialized");
  return serviceAccess;
}

/**
 * 当前事件订阅。
 *
 * 放在模块级而不是 store 里：`IDisposable` 不是可序列化状态，
 * 放进 store 会污染快照比较（selector 比较可能因引用变化而误判）。
 * 它也不是"事实"，只是订阅句柄，因此不进入 state。
 */
let subscription: IDisposable | null = null;

export const useWorkbench = create<WorkbenchState & WorkbenchActions>((set, get) => ({
  connected: false,
  appVersion: null,

  projects: [],
  sessions: [],
  providers: [],
  activeProjectId: null,
  activeSessionId: null,

  rows: EMPTY_ROWS,
  totalCount: 0,
  firstRowId: null,

  control: EMPTY_CONTROL,
  meta: EMPTY_META,
  usage: emptySessionUsage(),
  pendingInteractions: [],
  revision: 0,
  seq: 0,

  composerText: "",
  errorMessage: null,
  loadingSessions: false,

  setConnected: (connected) => set({ connected }),
  setAppVersion: (version) => set({ appVersion: version }),

  async loadProjects() {
    const services = requireServices();
    const projects = await services.projectService.list();
    set({ projects });
    // 首次进入自动选中最近使用的项目，避免用户面对一个空工作台。
    if (!get().activeProjectId && projects.length > 0) {
      const first = projects[0];
      if (first) await get().selectProject(first.id);
    }
  },

  async loadProviders() {
    const services = requireServices();
    set({ providers: await services.providerService.list() });
  },

  async saveProvider(input) {
    const services = requireServices();
    try {
      await services.providerService.upsert({
        id: input.id,
        name: input.name.trim(),
        kind: input.kind,
        baseUrl: input.baseUrl,
        // 缺省表示"保留现有密钥"——UI 从不回传密钥本体。
        ...(input.apiKey !== undefined && input.apiKey.trim().length > 0
          ? { apiKey: input.apiKey.trim() }
          : {}),
      });
      await get().loadProviders();
    } catch (error) {
      set({ errorMessage: describe(error) });
      throw error;
    }
  },

  async addProject(rootPath) {
    const services = requireServices();
    try {
      const project = await services.projectService.add({ rootPath });
      await get().loadProjects();
      await get().selectProject(project.id);
    } catch (error) {
      set({ errorMessage: describe(error) });
    }
  },

  async selectProject(projectId) {
    const services = requireServices();
    await services.projectService.open({ projectId });
    get().disposeSubscription();
    set({ activeProjectId: projectId, activeSessionId: null, rows: EMPTY_ROWS });
    await get().loadSessions(projectId);
  },

  async loadSessions(projectId) {
    const services = requireServices();
    set({ loadingSessions: true });
    try {
      const sessions = await services.sessionService.list({ projectId });
      set({ sessions });
      const active = get().activeSessionId;
      // 已选会话仍存在时保持不变，否则自动选最新的一个。
      if (!active || !sessions.some((session) => session.id === active)) {
        const first = sessions[0];
        if (first) await get().selectSession(first.id);
      }
    } finally {
      set({ loadingSessions: false });
    }
  },

  async createSession() {
    const services = requireServices();
    const projectId = get().activeProjectId;
    if (!projectId) return;

    // 默认模型取第一个已配置密钥的 Provider，避免新建会话后无法直接发送。
    const provider = get().providers.find((entry) => entry.hasApiKey && entry.enabled);
    const model = provider
      ? { providerId: provider.id, modelId: provider.models[0]?.id ?? "" }
      : null;

    if (model && !model.modelId) {
      set({ errorMessage: t("vela.providerNoModels") });
      return;
    }

    try {
      const session = await services.sessionService.create({
        projectId,
        ...(model ? { model } : {}),
      });
      await get().loadSessions(projectId);
      await get().selectSession(session.id);

      if (!model) {
        set({
          errorMessage: t("vela.providerNoApiKey"),
        });
      }
    } catch (error) {
      set({ errorMessage: describe(error) });
    }
  },

  async selectSession(sessionId) {
    const services = requireServices();

    // 先解旧订阅再清状态：否则旧会话的帧会在新 snapshot 到达前
    // 短暂写进新会话的行列表（"切会话看到上一段对话"的经典表现）。
    get().disposeSubscription();

    set({
      activeSessionId: sessionId,
      rows: EMPTY_ROWS,
      totalCount: 0,
      firstRowId: null,
      control: EMPTY_CONTROL,
      meta: EMPTY_META,
      usage: emptySessionUsage(),
      pendingInteractions: [],
      revision: 0,
      seq: 0,
    });

    subscribeToSession(services, sessionId);
  },

  async removeSession(sessionId) {
    const services = requireServices();
    if (get().activeSessionId === sessionId) get().disposeSubscription();
    await services.sessionService.remove({ sessionId });
    const projectId = get().activeProjectId;
    if (projectId) await get().loadSessions(projectId);
  },

  async patchActiveSession(patch) {
    const services = requireServices();
    const sessionId = get().activeSessionId;
    if (!sessionId) return;
    try {
      const session = await services.sessionService.patch({ sessionId, ...patch });
      // 用服务端返回的会话整体替换，避免本地拼出一个与库里不一致的对象。
      set((state) => ({
        sessions: state.sessions.map((entry) => (entry.id === sessionId ? session : entry)),
      }));
    } catch (error) {
      set({ errorMessage: describe(error) });
    }
  },

  async sendMessage(text) {
    const services = requireServices();
    const sessionId = get().activeSessionId;
    if (!sessionId || text.trim().length === 0) return;

    try {
      await services.agentService.send({ sessionId, text });
      set({ composerText: "" });
    } catch (error) {
      set({ errorMessage: describe(error) });
    }
  },

  async cancelRun() {
    const services = requireServices();
    const sessionId = get().activeSessionId;
    if (!sessionId) return;
    await services.agentService.cancel({ sessionId }).catch(() => undefined);
  },

  async respondPermission(input) {
    const services = requireServices();
    const sessionId = get().activeSessionId;
    if (!sessionId) return;

    await services.agentService
      .respondPermission({
        sessionId,
        interactionId: input.interactionId,
        decision: input.decision,
        ...(input.sessionPermissionUpdates
          ? { sessionPermissionUpdates: input.sessionPermissionUpdates }
          : {}),
      })
      .catch((error: unknown) => set({ errorMessage: describe(error) }));
  },

  setComposerText: (text) => set({ composerText: text }),
  clearError: () => set({ errorMessage: null }),
  setError: (message) => set({ errorMessage: message }),

  /**
   * 应用一帧增量。
   *
   * 关键判定：**只有连续 seq 才追加**。
   * 一旦发现跳号（推送丢失、页面挂起后恢复），直接丢弃并重新订阅拿快照，
   * 而不是尝试"修复"。修复逻辑永远有边界情况，重新拉快照是唯一可靠的做法。
   */
  applyFrame(frame) {
    const state = get();

    if (frame.payload.kind === "snapshot") {
      const snapshot = frame.payload;
      set({
        rows: snapshot.rows.window,
        totalCount: snapshot.rows.totalCount,
        firstRowId: snapshot.rows.firstRowId,
        control: snapshot.control,
        meta: snapshot.meta,
        usage: snapshot.usage,
        pendingInteractions: snapshot.pendingInteractions,
        revision: snapshot.revision,
        seq: frame.toSeq,
      });
      return;
    }

    if (frame.fromSeq !== state.seq) {
      void resync();
      return;
    }

    let next: ProjectionState = {
      rows: state.rows,
      totalCount: state.totalCount,
      firstRowId: state.firstRowId,
      control: state.control,
      meta: state.meta,
      usage: state.usage,
      pendingInteractions: state.pendingInteractions,
      revision: state.revision,
    };
    for (const delta of frame.payload.deltas) {
      next = applyDelta(next, delta);
    }

    set({ ...next, seq: frame.toSeq });
  },

  disposeSubscription() {
    subscription?.dispose();
    subscription = null;
    // 递增代际：重连/切会话后，旧订阅仍在途的帧必须被丢弃。
    subscriptionGeneration += 1;
  },
}));

/**
 * 订阅代际。
 *
 * Host 的帧里没有可用的"这是第几次订阅"标识（subscriptionId 目前等于 sessionId），
 * 而 `dispose` 是异步 RPC：切会话后旧订阅仍可能推来一帧。代际在客户端闭环解决
 * —— 旧代际的回调直接丢弃，绝不把 A 会话的行写进 B 会话。
 */
let subscriptionGeneration = 0;
let resyncInFlight = false;

/**
 * 建立某个会话的事件订阅。
 *
 * 注意 `onDynamicSessionEvent` 返回的是 `Event`（订阅函数）：
 * 调用它并传入回调才真正触发 `rpc.listen`；返回的 `IDisposable` 触发 `rpc.dispose`。
 * 这就是 ZCode 的 `listen` 生命周期——没有这一步，"退订"永远得不到执行。
 */
function subscribeToSession(services: ServiceAccess, sessionId: string): void {
  const event = services.agentService.onDynamicSessionEvent({ sessionId });
  const generation = ++subscriptionGeneration;
  subscription = event((frame) => {
    if (generation !== subscriptionGeneration) return;
    useWorkbench.getState().applyFrame(frame);
  });
}

/**
 * 重新订阅以拿新快照（seq 断档时）。
 *
 * 先解旧订阅：否则旧订阅继续推送，与新的快照互相覆盖。
 * 同一时刻只允许一个 resync：两帧 gap 连续到达时，两个并发订阅
 * 只有最后一个句柄被保留，前一个会泄漏并重复推送。
 */
async function resync(): Promise<void> {
  if (resyncInFlight) return;
  resyncInFlight = true;
  try {
    const state = useWorkbench.getState();
    const sessionId = state.activeSessionId;
    if (!sessionId) return;

    state.disposeSubscription();
    subscribeToSession(requireServices(), sessionId);
  } finally {
    resyncInFlight = false;
  }
}

/**
 * 纯函数：应用单条 delta。
 *
 * 语义是 ZCode `zcode-protocol-v4/apply.ts` 的宿主化改写，不得引入额外分支：
 * - 未加载 rowId 的 upsert/delta 是 no-op（不"复活"被逐出的行）；
 * - `row.removed` 删除 fromRowId 及之后的全部行；
 * - `state.updated` 键级整体替换，绝不深合并。
 */
export function applyDelta(state: ProjectionState, delta: DeltaOp): ProjectionState {
  switch (delta.op) {
    case "row.appended": {
      // 去重：重连后可能收到重叠帧，重复 append 会让同一行出现两次。
      if (state.rows.some((entry) => entry.rowId === delta.row.rowId)) return state;
      return {
        ...state,
        rows: [...state.rows, delta.row],
        totalCount: state.totalCount + 1,
        firstRowId: state.firstRowId ?? delta.row.rowId,
      };
    }
    case "row.upserted": {
      const index = state.rows.findLastIndex((entry) => entry.rowId === delta.row.rowId);
      if (index === -1) return state;
      const rows = [...state.rows];
      rows[index] = delta.row;
      return { ...state, rows };
    }
    case "row.delta": {
      const index = state.rows.findLastIndex((entry) => entry.rowId === delta.rowId);
      const target = index === -1 ? undefined : state.rows[index];
      if (target === undefined) return state;
      const rows = [...state.rows];
      rows[index] = appendToRow(target, delta.path, delta.append);
      return { ...state, rows };
    }
    case "row.removed": {
      const rows = state.rows.filter((entry) => entry.rowId < delta.fromRowId);
      const removed = state.rows.length - rows.length;
      const removesEntireActiveBranch =
        state.firstRowId !== null && delta.fromRowId <= state.firstRowId;
      return {
        ...state,
        rows,
        totalCount: removesEntireActiveBranch
          ? 0
          : Math.max(0, state.totalCount - removed),
        firstRowId: removesEntireActiveBranch ? null : state.firstRowId,
      };
    }
    case "state.updated": {
      const patch = delta.patch;
      return {
        ...state,
        control: patch.control ?? state.control,
        meta: patch.meta ?? state.meta,
        usage: patch.usage ?? state.usage,
        pendingInteractions: patch.pendingInteractions ?? state.pendingInteractions,
        revision: patch.revision ?? state.revision,
      };
    }
  }
}

/** 流式追加：路径不存在或行类型不匹配时 no-op（协议保证不会发生）。 */
function appendToRow(
  row: ConversationRow,
  path: "text" | "inputText" | "output.text" | "summaryText",
  append: string,
): ConversationRow {
  switch (path) {
    case "text":
      if (row.kind === "assistantText" || row.kind === "reasoning") {
        return { ...row, text: row.text + append };
      }
      return row;
    case "inputText":
      if (row.kind === "toolCall") {
        return { ...row, inputText: row.inputText + append };
      }
      return row;
    case "output.text":
      if (row.kind === "toolCall" && row.output) {
        return { ...row, output: { ...row.output, text: row.output.text + append } };
      }
      return row;
    case "summaryText":
      // subagent 行（ZCode 的 summaryText 宿主）尚未实现。
      return row;
  }
}

function describe(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
