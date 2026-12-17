import type {
  AgentListingDeltaPayload,
  BackgroundBashJob,
  ConversationFrame,
  ConversationRow,
  InputRouting,
  PendingInteraction,
  QueueState,
  Session,
  SessionControl,
  SessionErrorInfo,
  SessionUsageState,
  SubagentProjectionState,
  TodoItem,
  GoalState,
} from "@vela/shared";
import type { ReadFileStateMap } from "@vela/agent-core";
import {
  PROTOCOL_LIMITS,
  PROTOCOL_VERSION,
  displayConversationRowSchema,
} from "@vela/shared";

/**
 * 会话状态的纯投影：把"持久事实 + 运行中事实"合成为控制面与快照。
 *
 * 从 `session-runtime.ts` 拆出（行数上限与职责双重原因）：
 * 这里没有任何 IO 与可变状态，输入齐全就能算出输出，便于单独测试。
 */

/** 控制面。`active` 是运行中 turn 的最小事实，不把编排对象 leak 进来。 */
export function projectControl(input: {
  session: Session | null;
  active: { stopping: boolean; startedAtMs?: number } | undefined;
  lastError: SessionErrorInfo | null;
}): SessionControl {
  const active = input.active;
  return {
    phase: input.session?.phase ?? "draft",
    sessionEnded: input.session?.sessionEnded ?? false,
    canStop: active !== undefined,
    stopState:
      active === undefined
        ? "idle"
        : active.stopping
          ? "stopping"
          : "stoppable",
    stopTargetKind: active === undefined ? "unknown" : "assistant",
    lastError: input.lastError,
    // 结构化跑动起点：UI 计时直读（审计 A1），不再从展示行倒推。
    runningStartedAt: active?.startedAtMs ?? null,
  };
}

/**
 * 输入路由（ZCode `inputRouting`）：运行中提交只能入队；空闲立即开始。
 * Vela 没有 steer/命令拦截，不会下发 guide / reject / choice。
 */
export function projectInputRouting(isRunning: boolean): InputRouting {
  return isRunning ? { mode: "enqueue" } : { mode: "startNow" };
}

/**
 * 轮内权限等待累计（ZCode `header.activeMs` 要排除这段）：
 * 已结束等待取累计值，仍在挂起的按 nowMs 折成时长。
 * 从 runtime 的轮尾拆出——纯投影，与编排无关。
 */
export function projectPermissionWaitMs(
  active:
    | { permissionWaitMs: number; permissionWaitStartedAt: number | null }
    | undefined,
  now: number,
): number {
  if (!active) return 0;
  const pending =
    active.permissionWaitStartedAt === null
      ? 0
      : Math.max(0, now - active.permissionWaitStartedAt);
  return active.permissionWaitMs + pending;
}

/**
 * 按会话取（或创建）已读文件状态。
 *
 * 从 runtime 拆出：这是 map 的 lazy 初始化，与运行时编排无关；
 * 放在纯投影旁边让 runtime 只保留"谁在什么时候调用"。
 */
export function ensureReadState(
  states: Map<string, ReadFileStateMap>,
  sessionId: string,
): ReadFileStateMap {
  const existing = states.get(sessionId);
  if (existing) return existing;
  const state: ReadFileStateMap = new Map();
  states.set(sessionId, state);
  return state;
}

/**
 * 系统提醒行（技能清单公告）的载荷投影。
 *
 * 纯函数：把公告结果映射成待写入的行，runtime 不需要知道字段集合。
 */
export function projectSystemReminderRow(row: {
  text: string;
  skillsListingDelta?: { names: string[]; fingerprints: string[] };
  agentListingDelta?: AgentListingDeltaPayload;
}):
  | {
      kind: "systemReminder";
      source: "skills_listing";
      text: string;
      skillsListingDelta: { names: string[]; fingerprints: string[] };
    }
  | {
      kind: "systemReminder";
      source: "agent_listing";
      text: string;
      agentListingDelta: AgentListingDeltaPayload;
    } {
  // 来源由携带的结构化增量决定（两个来源的 delta 互斥）：
  // 行 schema 的 source 是闭集，side-table 字段必须与它对应，否则水合回放
  // 时无法判断该读哪一份增量。
  if (row.agentListingDelta) {
    return {
      kind: "systemReminder",
      source: "agent_listing",
      text: row.text,
      agentListingDelta: row.agentListingDelta,
    };
  }
  if (!row.skillsListingDelta) {
    throw new Error("systemReminder.row-missing-delta");
  }
  return {
    kind: "systemReminder",
    source: "skills_listing",
    text: row.text,
    skillsListingDelta: row.skillsListingDelta,
  };
}
/**
 * 行日志代际。
 *
 * Vela 的行日志只追加、从不重写，因此代际由会话创建时间派生且永不变更。
 * 将来若实现日志重写（压缩落盘、fork），必须在这里改成一个会变化的标识。
 */
export function logEpochOf(session: Session): string {
  return "epoch:1:" + session.id + ":" + String(session.createdAt);
}

/**
 * 快照帧。尾部窗口 + 全序计数，形状照 ZCode `conversationSnapshotSchema`。
 *
 * 快照只带尾部窗口：会话越长，每次重连搬运的行越多，而用户实际只从尾部回看。
 * `totalCount` / `firstRowId` 让客户端知道上面还有没有内容。
 */
export function buildSnapshotFrame(input: {
  session: Session;
  rows: readonly ConversationRow[];
  /**
   * 全量行数。rows 只带尾部窗口时必须单独传——
   * `rows.length` 是窗口大小，不是会话总行数，错值会让客户端误判 hasMore。
   */
  totalCount?: number;
  /**
   * 全序首行 id。必须是**全会话**最小 rowId，不能拿尾窗第一行——
   * 客户端据此判 `hasOlderRows`，填错会让长会话永远卷不到顶。
   */
  firstRowId?: number | null;
  seq: number;
  control: SessionControl;
  usage: SessionUsageState;
  pendingInteractions: PendingInteraction[];
  inputRouting: InputRouting;
  queue: QueueState;
  todos: TodoItem[];
  subagents: SubagentProjectionState;
  backgroundWorks?: BackgroundBashJob[];
  /** 会话目标（缺席 = 从未设过，ZCode 同纪律：客户端按 null 处理）。 */
  goal?: GoalState | null;
}): ConversationFrame {
  const window = toDisplayWindow(
    input.rows.slice(-PROTOCOL_LIMITS.snapshotTailWindowRows),
  );
  return {
    subscriptionId: input.session.id,
    fromSeq: 0,
    toSeq: input.seq,
    payload: {
      kind: "snapshot",
      protocolVersion: PROTOCOL_VERSION,
      sessionId: input.session.id,
      logEpoch: logEpochOf(input.session),
      seq: input.seq,
      revision: input.seq,
      control: input.control,
      meta: {
        title: input.session.title,
        titleSource: input.session.titleSource,
      },
      usage: input.usage,
      pendingInteractions: input.pendingInteractions,
      inputRouting: input.inputRouting,
      queue: input.queue,
      todos: input.todos,
      subagents: input.subagents,
      ...(input.backgroundWorks?.length ? { backgroundWorks: input.backgroundWorks } : {}),
      ...(input.goal !== undefined ? { goal: input.goal } : {}),
      rows: {
        window,
        totalCount: input.totalCount ?? input.rows.length,
        firstRowId: input.firstRowId ?? input.rows[0]?.rowId ?? null,
      },
    },
  };
}

/** 命令展开和技能正文只存 Host。快照、分页与实时帧共用同一个展示投影。 */
export function projectDisplayRow(row: import("@vela/shared").WireConversationRow): import("@vela/shared").WireConversationRow;
export function projectDisplayRow(row: ConversationRow): ConversationRow;
export function projectDisplayRow(row: ConversationRow): ConversationRow {
  if (row.kind !== "userInput" || (row.modelInput === undefined && row.textWithSkillContext === undefined)) return row;
  const { modelInput: _prompt, textWithSkillContext: _context, ...visible } = row;
  return visible;
}

/** 快照逐行降级，读不懂的旧行不阻断整份历史。 */
function toDisplayWindow(
  rows: readonly ConversationRow[],
): ConversationRow[] {
  const window: ConversationRow[] = [];
  for (const row of rows) {
    const parsed = displayConversationRowSchema.safeParse(row);
    if (parsed.success) window.push(projectDisplayRow(parsed.data));
  }
  return window;
}
