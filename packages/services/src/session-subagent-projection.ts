import type {
  EndedSubagentSummary,
  RunningSubagentSummary,
  SubagentProjectionState,
} from "@vela/shared";
import { nowMs } from "@vela/shared";
import type { SessionFramePublisher } from "./session-frame-publisher.js";

/**
 * 子智能体运行态投影（照 ZCode `product-projection.ts` 的
 * `materializeSubagentProjection` 的宿主化改写）。
 *
 * **为什么需要这份投影**（与 `subagent` 行的分工）：
 * 行是 append-only 事实流——"某个时刻派生了一个子智能体"，它会随轮次折叠进
 * 历史；投影是**可变更的现状**——"现在有几个在跑、这一批结束了哪些"。
 * ZCode 的 composer 状态胶囊、右侧子会话 tab 的回收判定、打开子会话的入口
 * 全部读投影。只有行的话，用户收起历史后子代理就从界面上消失了。
 *
 * 状态所有权：
 * - `childSessionIds`：本会话**派生过的全部** child 会话（含已结束），
 *   右侧 tab 依据它判断 tab 是否仍然有效（ZCode 同语义）。
 * - `running`：当前在跑的子代理，按 `startedAt` **降序**（新的在上；
 *   ZCode `product-projection.ts` 的排序同款）。
 * - `endedTotal = childSessionIds.length - running.length`（ZCode 同式）。
 * - `ended`：尾部窗口，只保留最近 `ENDED_WINDOW` 条；完整目录走 cursor
 *   query（Vela 未实现目录页，窗口够用）。
 *
 * 与 ZCode 的偏离：
 * - ZCode 从事件日志重放派生投影（`latestRowByChildId` + `invalidSubagentChildSessionIds`），
 *   Vela 的 SubagentService 是权威调用方，由它显式 report 状态，投影只做归约；
 * - `waiting` / `blocked` 两个细分状态 Vela 不产出（没有 steer / 轮内模型等待），
 *   枚举保留 ZCode 原样。
 */

/** 已结束摘要的尾部窗口大小（ZCode `boundEndedSubagentPreviews` 同定位）。 */
const ENDED_WINDOW = 32;

interface MutableEntry {
  childSessionId: string;
  agentId?: string;
  toolCallId?: string;
  subagentType: string;
  title: string;
  summary?: string;
  status:
    | "running"
    | "waiting"
    | "blocked"
    | "success"
    | "failed"
    | "cancelled";
  stopControl?: { taskId: string; executionId: string };
  startedAt?: number;
  endedAt?: number;
}

/**
 * 会话删档时的清理钩子：投影是 Host 内存态，随会话消失即可。
 * 这里只提供显式 forget，避免删除后仍持有字符串集合。
 */
export class SessionSubagentProjection {
  /** sessionId → (childSessionId → entry)。 */
  private readonly entries = new Map<string, Map<string, MutableEntry>>();
  private readonly revisions = new Map<string, number>();

  constructor(
    private readonly frames: Pick<SessionFramePublisher, "broadcastState">,
  ) {}

  /**
   * 记录一次子代理启动（running）。
   *
   * Agent 工具在父轮里执行时调用；同一 childSessionId 重复 report 是幂等的
   * （重试 / 恢复只更新摘要字段，不重复计入 childSessionIds）。
   */
  reportRunning(
    sessionId: string,
    input: {
      childSessionId: string;
      agentId?: string;
      toolCallId?: string;
      subagentType: string;
      title: string;
      summary?: string;
      status?: "running" | "waiting" | "blocked";
      stopControl?: { taskId: string; executionId: string };
      startedAt?: number;
    },
  ): void {
    const table = this.tableFor(sessionId);
    const existing = table.get(input.childSessionId);
    table.set(input.childSessionId, {
      ...(existing ?? {}),
      childSessionId: input.childSessionId,
      ...(input.agentId ? { agentId: input.agentId } : {}),
      ...(input.toolCallId ? { toolCallId: input.toolCallId } : {}),
      subagentType: input.subagentType,
      title: input.title,
      ...(input.summary !== undefined ? { summary: input.summary } : {}),
      status: input.status ?? "running",
      ...(input.stopControl ? { stopControl: input.stopControl } : {}),
      startedAt: existing?.startedAt ?? input.startedAt ?? nowMs(),
      endedAt: undefined,
    });
    this.publish(sessionId, table);
  }

  /**
   * 记录一次子代理终态。
   *
   * 未知 childSessionId 直接忽略：投影晚于服务重启丢失时，
   * 一条孤立的终态不该凭空造出"派发过"的记录（ZCode 的 invalid id 同判据）。
   */
  reportEnded(
    sessionId: string,
    input: {
      childSessionId: string;
      status: "success" | "failed" | "cancelled";
      summary?: string;
      endedAt?: number;
    },
  ): void {
    const table = this.entries.get(sessionId);
    const existing = table?.get(input.childSessionId);
    if (!table || !existing) return;
    table.set(input.childSessionId, {
      ...existing,
      status: input.status,
      ...(input.summary !== undefined ? { summary: input.summary } : {}),
      stopControl: undefined,
      endedAt: input.endedAt ?? nowMs(),
    });
    this.publish(sessionId, table);
  }

  /** 快照 / state 补丁用的完整投影值。空表时返回空投影（含 revision 0）。 */
  stateFor(sessionId: string): SubagentProjectionState {
    return this.build(sessionId, this.entries.get(sessionId));
  }

  /**
   * 启动恢复用的静默回填（Host 构造期还没有订阅者，不广播、不推进 revision）。
   *
   * 只接受已结束项：上个进程残留的 running 行由调用方先收口成 cancelled，
   * 这里不产出"活跃中"——否则重启后会谎报有一批子代理正在跑。
   */
  seed(
    sessionId: string,
    entries: ReadonlyArray<{
      childSessionId: string;
      subagentType: string;
      title: string;
      status: "success" | "failed" | "cancelled";
      startedAt?: number;
      endedAt?: number;
    }>,
  ): void {
    const table = this.tableFor(sessionId);
    for (const entry of entries) {
      table.set(entry.childSessionId, {
        childSessionId: entry.childSessionId,
        subagentType: entry.subagentType,
        title: entry.title,
        status: entry.status,
        ...(entry.startedAt !== undefined
          ? { startedAt: entry.startedAt }
          : {}),
        ...(entry.endedAt !== undefined ? { endedAt: entry.endedAt } : {}),
      });
    }
  }

  /**
   * 停止后仍待终态确认时不动投影：终态由 `reportEnded` 收口，
   * 否则会出现「已停止但仍在 running」与终态通知赛跑的双事实。
   */
  forget(sessionId: string): void {
    this.entries.delete(sessionId);
    this.revisions.delete(sessionId);
  }

  private tableFor(sessionId: string): Map<string, MutableEntry> {
    const existing = this.entries.get(sessionId);
    if (existing) return existing;
    const table = new Map<string, MutableEntry>();
    this.entries.set(sessionId, table);
    return table;
  }

  /**
   * 归约成协议形状。只有语义变化才推进 revision 并广播——
   * 重复 report 同一状态不能让客户端每帧重渲染（ZCode 的
   * `JSON.stringify(semanticState) === ...` 早退同判据）。
   */
  private publish(sessionId: string, table: Map<string, MutableEntry>): void {
    const next = this.build(sessionId, table);
    const revision = (this.revisions.get(sessionId) ?? 0) + 1;
    this.revisions.set(sessionId, revision);
    this.frames.broadcastState(sessionId, {
      subagents: { ...next, revision },
    });
  }

  private build(
    sessionId: string,
    table: Map<string, MutableEntry> | undefined,
  ): SubagentProjectionState {
    const revision = this.revisions.get(sessionId) ?? 0;
    if (!table || table.size === 0) {
      return { revision, childSessionIds: [], running: [], endedTotal: 0 };
    }
    const all = [...table.values()];
    const running: RunningSubagentSummary[] = all
      .filter(
        (entry) =>
          entry.status === "running" ||
          entry.status === "waiting" ||
          entry.status === "blocked",
      )
      .map((entry) => ({
        childSessionId: entry.childSessionId,
        ...(entry.agentId ? { agentId: entry.agentId } : {}),
        ...(entry.toolCallId ? { toolCallId: entry.toolCallId } : {}),
        subagentType: entry.subagentType,
        title: entry.title,
        ...(entry.summary !== undefined ? { summary: entry.summary } : {}),
        status: entry.status as "running" | "waiting" | "blocked",
        ...(entry.stopControl ? { stopControl: entry.stopControl } : {}),
        ...(entry.startedAt !== undefined
          ? { startedAt: entry.startedAt }
          : {}),
      }))
      .sort(
        (left, right) =>
          (right.startedAt ?? 0) - (left.startedAt ?? 0) ||
          right.childSessionId.localeCompare(left.childSessionId),
      );

    const ended: EndedSubagentSummary[] = all
      .filter(
        (entry) =>
          entry.status === "success" ||
          entry.status === "failed" ||
          entry.status === "cancelled",
      )
      .map((entry) => ({
        childSessionId: entry.childSessionId,
        ...(entry.agentId ? { agentId: entry.agentId } : {}),
        ...(entry.toolCallId ? { toolCallId: entry.toolCallId } : {}),
        subagentType: entry.subagentType,
        title: entry.title,
        ...(entry.summary !== undefined ? { summary: entry.summary } : {}),
        status: entry.status as "success" | "failed" | "cancelled",
        ...(entry.startedAt !== undefined
          ? { startedAt: entry.startedAt }
          : {}),
        ...(entry.endedAt !== undefined ? { endedAt: entry.endedAt } : {}),
      }))
      .sort((left, right) => (right.endedAt ?? 0) - (left.endedAt ?? 0))
      .slice(0, ENDED_WINDOW);

    const childSessionIds = all.map((entry) => entry.childSessionId);
    return {
      revision,
      childSessionIds,
      running,
      // 照 ZCode：结束总数由全集减运行集算出，不另存计数器；
      // 它与 ended 窗口长度不同（窗口只带最近一批）。
      endedTotal: Math.max(0, childSessionIds.length - running.length),
      ...(ended.length > 0 ? { ended } : {}),
    };
  }
}
