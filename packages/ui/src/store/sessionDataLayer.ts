import type { IDisposable } from "@vela/rpc";
import type { ServiceAccess } from "@vela/client";
import type { ConversationFrame } from "@vela/shared";
import { PROTOCOL_LIMITS } from "@vela/shared";
import type { WorkbenchActions, WorkbenchState } from "./workbenchTypes.js";
import { describeError } from "../lib/errors.js";
import {
  applyDelta,
  emptySessionProjection,
  EMPTY_SUBAGENTS,
  hasOlderRows,
  mergeOlderRows,
  type ProjectionState,
} from "./projection.js";

/**
 * 会话数据层：按会话持有投影与订阅（对齐 ZCode `v4/sessionDataLayer.ts`）。
 *
 * ZCode 的切换语义：
 * - 每个会话一份投影 store，切走只释放引用；
 * - 引用归零后保留订阅 `SESSION_DATA_LAYER_KEEP_WARM_MS`（30s），
 *   期间切回来直接复用投影，不回到 loading，也不等新快照；
 * - 订阅失败落在会话自己的状态里（error + retry），不在 acquire 时抛出。
 *
 * Vela 只有单会话视图，因此不需要 refCount，只保留「active / keep-warm」两态；
 * 界面仍从 workbench 的顶层字段读取投影，本层在帧到达时把当前会话的投影
 * 同步进去，后台会话只更新自己的 entry。
 */
export const SESSION_DATA_LAYER_KEEP_WARM_MS = 30_000;
/** 冷订阅迟迟没有快照的兜底时间（与 ZCode 的订阅错误面板同一目的）。 */
const SNAPSHOT_TIMEOUT_MS = 10_000;

export type SessionProjectionState = ProjectionState & { seq: number };

export interface SessionEntrySnapshot {
  sessionId: string;
  projection: SessionProjectionState;
  /** connecting：还没有可用快照；ready：可渲染；error：需要用户重试。 */
  status: "connecting" | "ready" | "error";
  error: string | null;
  /** 已收到过快照。resync 期间保留旧行，不把界面打回加载态。 */
  hasSnapshot: boolean;
}

interface SessionEntry extends SessionEntrySnapshot {
  approvalWaiters: Set<() => void>;
  snapshotWaiters: Set<() => void>;
  subscription: IDisposable | null;
  generation: number;
  snapshotTimer: ReturnType<typeof setTimeout> | null;
  keepWarmTimer: ReturnType<typeof setTimeout> | null;
  /** loadOlder 在途标记（单飞防重入，对齐 ZCode store 的 loadingOlder）。 */
  loadingOlder: boolean;
}

type WorkbenchApi = {
  getState(): WorkbenchState & WorkbenchActions;
  setState(partial: Partial<WorkbenchState & WorkbenchActions>): void;
};

const entries = new Map<string, SessionEntry>();
let workbench: WorkbenchApi | null = null;
let servicesRef: ServiceAccess | null = null;

/**
 * 待发布的投影帧：每个会话只保留最后一帧。
 *
 * 原因/修复依据（ZCode `conversationProjectionStore.applyConversationDeltas`
 * + `docs/streaming-markdown-reveal.md`「上游 30ms 合并」）：provider 一个 token
 * 一个 delta 帧，旧实现每帧同步 `workbench.setState` → 全数组拷贝 → Streamdown
 * 整段重解析 + 多次 useLayoutEffect 读写几何量，高频 token 时一卡一卡。
 * 帧仅作为「最新投影」暂存，rAF 每绘制帧只发一次 UI 更新；Node 测试环境没有
 * rAF（单帧同步投递），所以纯数据层断言的行为完全不变。
 */
const pendingFramePublishes = new Set<SessionEntry>();
let publishFrameHandle: number | null = null;

function schedulePublish(entry: SessionEntry): void {
  pendingFramePublishes.add(entry);
  if (typeof requestAnimationFrame !== "function") {
    flushFramePublishes();
    return;
  }
  if (publishFrameHandle !== null) return;
  publishFrameHandle = requestAnimationFrame(() => {
    publishFrameHandle = null;
    flushFramePublishes();
  });
}

function flushFramePublishes(): void {
  for (const entry of pendingFramePublishes) publish(entry);
  pendingFramePublishes.clear();
}

/** 由 workbench 在自己创建后注册；数据层不反向导入 store，避免循环依赖。 */
export function attachSessionDataLayer(api: WorkbenchApi): void {
  workbench = api;
}

export function acquireSession(
  services: ServiceAccess,
  sessionId: string,
): SessionEntrySnapshot {
  servicesRef = services;
  let entry = entries.get(sessionId);
  if (!entry) {
    entry = {
      sessionId,
      approvalWaiters: new Set(),
      snapshotWaiters: new Set(),
      projection: emptySessionProjection(),
      status: "connecting",
      error: null,
      hasSnapshot: false,
      subscription: null,
      generation: 0,
      snapshotTimer: null,
      keepWarmTimer: null,
      loadingOlder: false,
    };
    entries.set(sessionId, entry);
    subscribe(entry);
  } else if (entry.keepWarmTimer !== null) {
    // keep-warm 命中：沿用原 store 与订阅，切回来立刻有内容。
    clearTimeout(entry.keepWarmTimer);
    entry.keepWarmTimer = null;
  }
  publish(entry);
  return snapshotOf(entry);
}

/** 切走会话：保留订阅 30s（ZCode keep-warm），超时后真正退订并丢弃投影。 */
export function releaseSession(sessionId: string): void {
  const entry = entries.get(sessionId);
  if (!entry || entry.keepWarmTimer !== null) return;
  entry.keepWarmTimer = setTimeout(() => {
    entry.keepWarmTimer = null;
    // 计时器排队期间又切回来了：acquire 已清掉计时器，这里只做兜底。
    if (workbench?.getState().activeSessionId === sessionId) return;
    destroyEntry(entry);
  }, SESSION_DATA_LAYER_KEEP_WARM_MS);
}

/** 等首帧快照落位（或失败/取消）后再继续，用于冷启动恢复避免挂空会话壳。 */
export function waitForSessionSnapshot(sessionId: string, signal?: AbortSignal): Promise<void> {
  const entry = entries.get(sessionId);
  if (!entry || entry.hasSnapshot || entry.status === "error" || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const check = () => {
      if (signal?.aborted || entries.get(sessionId) !== entry || entry.hasSnapshot || entry.status === "error") {
        entry.snapshotWaiters.delete(check);
        signal?.removeEventListener("abort", check);
        resolve();
      }
    };
    entry.snapshotWaiters.add(check);
    signal?.addEventListener("abort", check, { once: true });
    check();
  });
}

/** 复用会话订阅，等准确的审批卡可显示后再切走当前编辑界面。 */
export async function waitForApprovalCard(
  services: ServiceAccess, sessionId: string, interactionId: string, signal: AbortSignal,
): Promise<boolean> {
  acquireSession(services, sessionId);
  const entry = entries.get(sessionId)!;
  try {
    if (entry.status === "error") retrySession(services, sessionId);
    return await new Promise<boolean>((resolve) => {
      function finish(ready: boolean): void {
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        entry.approvalWaiters.delete(check);
        resolve(ready);
      }
      const cancel = () => finish(false);
      const check = () => {
        if (signal.aborted || entries.get(sessionId) !== entry || entry.status === "error") return cancel();
        if (entry.status === "ready" && entry.hasSnapshot &&
            entry.projection.pendingInteractions.some((item) => item.interactionId === interactionId)) finish(true);
      };
      const timer = setTimeout(cancel, SNAPSHOT_TIMEOUT_MS);
      signal.addEventListener("abort", cancel, { once: true });
      entry.approvalWaiters.add(check);
      check();
    });
  } finally {
    if (workbench?.getState().activeSessionId !== sessionId) releaseSession(sessionId);
  }
}

/** 删除 / 归档后立即丢弃投影，迟到帧不能再落回这个会话。 */
export function forgetSession(sessionId: string): void {
  const entry = entries.get(sessionId);
  if (entry) destroyEntry(entry);
}

/** 「重试」重新建立订阅并请求新快照；已有快照时保留内容，只清错误。 */
export function retrySession(services: ServiceAccess, sessionId: string): void {
  servicesRef = services;
  const entry = entries.get(sessionId);
  if (!entry) {
    acquireSession(services, sessionId);
    return;
  }
  if (entry.keepWarmTimer !== null) {
    clearTimeout(entry.keepWarmTimer);
    entry.keepWarmTimer = null;
  }
  entry.status = "connecting";
  entry.error = null;
  publish(entry);
  subscribe(entry);
}

/** 连接销毁 / 窗口卸载：与 ZCode `SessionDataLayer.dispose` 一致，全部退订。 */
export function disposeSessionDataLayer(): void {
  if (publishFrameHandle !== null && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(publishFrameHandle);
    publishFrameHandle = null;
  }
  pendingFramePublishes.clear();
  for (const entry of [...entries.values()]) destroyEntry(entry);
  entries.clear();
}

/** 当前会话的投影（测试与调试观测点）。 */
export function getSessionEntry(
  sessionId: string,
): SessionEntrySnapshot | null {
  const entry = entries.get(sessionId);
  return entry ? snapshotOf(entry) : null;
}

function subscribe(entry: SessionEntry): void {
  const services = servicesRef;
  if (!services) return;

  // 代际在 entry 内部闭环：旧订阅在 dispose 生效前仍可能推一帧，
  // 直接用 generation 丢弃，绝不把旧会话的行写进当前会话。
  entry.generation += 1;
  const generation = entry.generation;
  entry.subscription?.dispose();
  entry.subscription = null;
  clearSnapshotTimer(entry);

  entry.snapshotTimer = setTimeout(() => {
    entry.snapshotTimer = null;
    if (generation !== entry.generation) return;
    fail(entry, new Error("session.subscribe-timeout"));
  }, SNAPSHOT_TIMEOUT_MS);

  const event = services.agentService.onDynamicSessionEvent({
    sessionId: entry.sessionId,
  });
  entry.subscription = event(
    (frame) => {
      if (generation !== entry.generation) return;
      handleFrame(entry, frame);
    },
    (error) => {
      if (generation !== entry.generation) return;
      fail(entry, error);
    },
  );
}

function handleFrame(entry: SessionEntry, frame: ConversationFrame): void {
  clearSnapshotTimer(entry);

  if (frame.payload.kind === "snapshot") {
    const snapshot = frame.payload;
    entry.projection = {
      rows: snapshot.rows.window,
      totalCount: snapshot.rows.totalCount,
      firstRowId: snapshot.rows.firstRowId,
      control: snapshot.control,
      meta: snapshot.meta,
      usage: snapshot.usage,
      pendingInteractions: snapshot.pendingInteractions,
      inputRouting: snapshot.inputRouting,
      queue: snapshot.queue,
      todos: snapshot.todos,
      // 投影缺席（从未派生过子代理）按空投影处理，界面三处消费者不必各自兜底。
      subagents: snapshot.subagents ?? EMPTY_SUBAGENTS,
      backgroundWorks: snapshot.backgroundWorks ?? [],
      // goal 缺席（旧快照）按 null 处理；显式 null 亦然。
      goal: snapshot.goal ?? null,
      // 行日志代际：loadOlder 结果用它拒绝跨代拼接（ZCode atLogEpoch 校验）。
      logEpoch: snapshot.logEpoch,
      revision: snapshot.revision,
      seq: frame.toSeq,
    };
    entry.hasSnapshot = true;
    entry.status = "ready";
    entry.error = null;
    publish(entry);
    return;
  }

  // 能收到增量就说明链路已恢复；上一轮 listen 失败的结论作废。
  entry.status = "ready";
  entry.error = null;

  if (frame.fromSeq !== entry.projection.seq) {
    // 断档不做"修复"：对齐 ZCode store 的 forceSnapshot 重连，保留旧行等待新快照。
    entry.status = "connecting";
    publish(entry);
    subscribe(entry);
    return;
  }

  let next: ProjectionState = entry.projection;
  for (const delta of frame.payload.deltas) next = applyDelta(next, delta);
  entry.projection = { ...next, seq: frame.toSeq };
  // 只排队 UI 发布：投影本身始终逐帧累积，seq 校验与断档重连不受批处理影响。
  schedulePublish(entry);
}

function fail(entry: SessionEntry, error: unknown): void {
  clearSnapshotTimer(entry);
  entry.status = "error";
  entry.error = error instanceof Error ? error.message : String(error);
  publish(entry);
}

/**
 * 向上补拉一页历史（ZCode `conversationProjectionStore.loadOlder` 的宿主化改写）：
 * - 单飞：在途期间重复调用 no-op；
 * - 陈旧读防护：atLogEpoch ≠ 当前快照 epoch 的结果整体丢弃（跨行日志重置）；
 * - 游标校验：在途期间窗口首行变化（row.removed 截断 / resync 整体替换）→ 作废，
 *   防止把权威侧已移除的历史行复活；
 * - 合并以 rowId 为键：只收窗口首行之前的行，在途 delta 帧不受影响。
 * 失败不进 error 态：query 只读且可重发，留给下次触发重试。
 */
export function loadOlderSession(
  services: ServiceAccess,
  sessionId: string,
  limit: number = PROTOCOL_LIMITS.snapshotTailWindowRows,
): void {
  servicesRef = services;
  const entry = entries.get(sessionId);
  if (!entry || entry.loadingOlder) return;
  const projection = entry.projection;
  if (!hasOlderRows(projection.rows, projection.firstRowId)) return;
  const beforeRowId = projection.rows[0]?.rowId;
  if (beforeRowId === undefined) return;

  entry.loadingOlder = true;
  publish(entry);
  void services.sessionService
    .rowsRange({ sessionId, beforeRowId, limit })
    .then((result) => {
      const current = entry.projection;
      if (result.atLogEpoch !== current.logEpoch) return;
      if (current.rows[0]?.rowId !== beforeRowId) return;
      const rows = mergeOlderRows(current.rows, result.rows);
      if (rows === null) return;
      // firstRowId 是全序首行的权威标记，合并只扩窗口不改它。
      entry.projection = { ...current, rows };
    })
    .catch((error: unknown) => {
      if (entries.get(sessionId) === entry && workbench?.getState().activeSessionId === sessionId) {
        workbench.setState({ errorMessage: describeError(error) });
      }
    })
    .finally(() => {
      entry.loadingOlder = false;
      publish(entry);
    });
}

/** 只有当前会话的更新才写进 workbench；keep-warm 会话只更新自己的 entry。 */
function publish(entry: SessionEntry): void {
  for (const check of entry.approvalWaiters) check();
  for (const check of entry.snapshotWaiters) check();
  if (!workbench || entries.get(entry.sessionId) !== entry || workbench.getState().activeSessionId !== entry.sessionId)
    return;
  if (entry.status === "error") {
    workbench.setState({
      sessionLoading: false,
      sessionLoadError: describeError(entry.error),
    });
    return;
  }
  workbench.setState({
    ...entry.projection,
    sessionLoading: entry.status === "connecting" && !entry.hasSnapshot,
    sessionLoadError: null,
    loadingOlder: entry.loadingOlder,
  });
}

function destroyEntry(entry: SessionEntry): void {
  // 会话销毁后不再让它排队的帧写回 workbench（迟到帧防护的一部分）。
  pendingFramePublishes.delete(entry);
  entry.generation += 1;
  clearSnapshotTimer(entry);
  if (entry.keepWarmTimer !== null) {
    clearTimeout(entry.keepWarmTimer);
    entry.keepWarmTimer = null;
  }
  entry.subscription?.dispose();
  entry.subscription = null;
  entries.delete(entry.sessionId);
  for (const check of entry.approvalWaiters) check();
  for (const check of entry.snapshotWaiters) check();
}

function clearSnapshotTimer(entry: SessionEntry): void {
  if (entry.snapshotTimer === null) return;
  clearTimeout(entry.snapshotTimer);
  entry.snapshotTimer = null;
}

function snapshotOf(entry: SessionEntry): SessionEntrySnapshot {
  return {
    sessionId: entry.sessionId,
    projection: entry.projection,
    status: entry.status,
    error: entry.error,
    hasSnapshot: entry.hasSnapshot,
  };
}
