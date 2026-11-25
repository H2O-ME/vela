import { create } from "zustand";
import type { IDisposable } from "@vela/rpc";
import type {
  ConversationFrame,
  ConversationRow,
  DeltaOp,
  PermissionRequest,
  Project,
  ProviderView,
  Session,
} from "@vela/shared";
import type { ServiceAccess } from "@vela/client";

/**
 * 工作台状态。
 *
 * 数据流严格单向：RPC → store → 组件。组件永远不直接修改会话内容，
 * 只通过 service 发意图，然后等 store 被推送更新。
 * 这样"界面上看到的"与"服务端权威状态"不会分叉——分叉是这类应用最难查的 bug。
 *
 * 为什么不用 TanStack Query：会话内容是长连接增量流（snapshot + delta），
 * 不是可缓存的请求/响应。用 query 缓存反而要额外做失效与合并逻辑，
 * 而这里 delta 的合并规则由协议本身定义，直接实现更简单也更准确。
 * Query 仍然适合 settings / provider 列表这类真正的请求/响应（见页面级 hook）。
 */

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

  // 当前会话的投影
  rows: ConversationRow[];
  sessionStatus: string;
  /** 已收到的最大 seq，用于检测 delta 断档。 */
  seq: number;

  // 权限
  pendingPermission: PermissionRequest | null;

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

  sendMessage(text: string): Promise<void>;
  cancelRun(): Promise<void>;
  respondPermission(decision: "allow" | "allow_session" | "deny"): Promise<void>;

  setComposerText(text: string): void;
  clearError(): void;
  setError(message: string): void;

  applyFrame(frame: ConversationFrame): void;
  setPermissionRequest(request: PermissionRequest | null): void;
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
  sessionStatus: "idle",
  seq: 0,

  pendingPermission: null,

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
      set({ errorMessage: "The selected provider has no models configured." });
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
          errorMessage:
            "No provider has an API key yet. Add one in Settings before sending a message.",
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
      seq: 0,
      sessionStatus: "idle",
      pendingPermission: null,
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

  async respondPermission(decision) {
    const services = requireServices();
    const request = get().pendingPermission;
    const sessionId = get().activeSessionId;
    if (!request || !sessionId) return;

    set({ pendingPermission: null });
    await services.agentService
      .respondPermission({ sessionId, requestId: request.requestId, decision })
      .catch((error: unknown) => set({ errorMessage: describe(error) }));
  },

  setComposerText: (text) => set({ composerText: text }),
  clearError: () => set({ errorMessage: null }),
  setError: (message) => set({ errorMessage: message }),
  setPermissionRequest: (request) => set({ pendingPermission: request }),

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
      set({
        rows: frame.payload.rows,
        seq: frame.toSeq,
        sessionStatus: frame.payload.status,
      });
      return;
    }

    if (frame.fromSeq !== state.seq) {
      void resync();
      return;
    }

    let rows = state.rows;
    let status = state.sessionStatus;

    for (const delta of frame.payload.deltas) {
      const applied = applyDelta(rows, delta, status);
      rows = applied.rows;
      status = applied.status;
    }

    set({ rows, seq: frame.toSeq, sessionStatus: status });
  },

  disposeSubscription() {
    subscription?.dispose();
    subscription = null;
  },
}));

/**
 * 建立某个会话的事件订阅。
 *
 * 注意 `onDynamicSessionEvent` 返回的是 `Event`（订阅函数）：
 * 调用它并传入回调才真正触发 `rpc.listen`；返回的 `IDisposable` 触发 `rpc.dispose`。
 * 这就是 ZCode 的 `listen` 生命周期——没有这一步，"退订"永远得不到执行。
 */
function subscribeToSession(services: ServiceAccess, sessionId: string): void {
  const event = services.agentService.onDynamicSessionEvent({ sessionId });
  subscription = event((frame) => useWorkbench.getState().applyFrame(frame));
}

/**
 * 重新订阅以拿新快照（seq 断档时）。
 *
 * 先解旧订阅：否则旧订阅继续推送，与新的快照互相覆盖。
 */
async function resync(): Promise<void> {
  const state = useWorkbench.getState();
  const sessionId = state.activeSessionId;
  if (!sessionId) return;

  state.disposeSubscription();
  subscribeToSession(requireServices(), sessionId);
}

function applyDelta(
  rows: ConversationRow[],
  delta: DeltaOp,
  status: string,
): { rows: ConversationRow[]; status: string } {
  switch (delta.op) {
    case "row.appended": {
      const row = delta.row;
      // 去重：重连后可能收到重叠帧，重复 append 会让同一行出现两次。
      if (rows.some((entry) => entry.rowId === row.rowId)) return { rows, status };
      return { rows: [...rows, row], status };
    }
    case "row.upserted": {
      const row = delta.row;
      const index = rows.findIndex((entry) => entry.rowId === row.rowId);
      if (index === -1) return { rows: [...rows, row], status };
      const next = [...rows];
      next[index] = row;
      return { rows: next, status };
    }
    case "row.delta": {
      const index = rows.findIndex((entry) => entry.rowId === delta.rowId);
      if (index === -1) return { rows, status };
      const target = rows[index];
      if (!target || (target.kind !== "assistantText" && target.kind !== "reasoning")) {
        return { rows, status };
      }
      const next = [...rows];
      next[index] = { ...target, text: target.text + delta.append };
      return { rows: next, status };
    }
    case "row.removed":
      return { rows: rows.filter((entry) => entry.rowId !== delta.rowId), status };
    case "session.status":
      return { rows, status: delta.status };
    case "session.title":
      return { rows, status };
  }
}

function describe(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
