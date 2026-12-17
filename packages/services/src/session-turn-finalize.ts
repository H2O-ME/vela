import type { ConversationRowOf, TurnFileChangeSummary } from "@vela/shared";
import { nowMs } from "@vela/shared";
import type { SessionRepository } from "./session-repository.js";
import type { SessionFramePublisher } from "./session-frame-publisher.js";
import type { TurnUsage } from "./session-turn-projection.js";

/**
 * turn 收尾：把 turnHeader 从 running 推到终态。
 *
 * 从 SessionRuntime 拆出（行数上限）：这里只有"读 header → 算终态 → 写回"
 * 三步，不依赖运行中的 turn 对象，单独放文件便于按行验证。
 *
 * `activeMs` 是 ZCode 的权威工时：墙钟减去权限等待。旧行没有该字段，
 * UI 回落到 endedAt - startedAt，因此这里只在新轮写入。
 */
export function finalizeTurnRow(input: {
  sessions: SessionRepository;
  frames: SessionFramePublisher;
  sessionId: string;
  rowId: number;
  state: ConversationRowOf<"turnHeader">["state"];
  usage: TurnUsage;
  context?: { usedTokens: number; estimated?: boolean } | null;
  /** 本轮累计的审批等待时长；未传 = 0。 */
  permissionWaitMs?: number;
  /** 本轮 Write/Edit 汇总；没有写文件时缺省，header 不出现文件变更卡。 */
  fileChanges?: TurnFileChangeSummary;
}): void {
  const header = input.sessions.readRowById(input.sessionId, input.rowId);
  if (!header || header.kind !== "turnHeader") return;

  const endedAt = nowMs();
  const next: ConversationRowOf<"turnHeader"> = {
    ...header,
    state: input.state,
    endedAt,
    activeMs: Math.max(
      0,
      endedAt - header.startedAt - (input.permissionWaitMs ?? 0),
    ),
    ...(input.usage.outputTokens !== null
      ? { outputTokens: input.usage.outputTokens }
      : {}),
    ...(input.context ? {
      contextTokens: input.context.usedTokens,
      contextEstimated: input.context.estimated ?? false,
      contextThroughRowId: input.sessions.allocateRowId(input.sessionId) - 1,
    } : {}),
    ...(input.fileChanges ? { fileChanges: input.fileChanges } : {}),
  };
  input.frames.updateRow(input.sessionId, next, {
    op: "row.upserted",
    row: next,
  });
}
