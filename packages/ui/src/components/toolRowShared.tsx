import { useEffect, useState } from "react";
import type { ConversationRowOf } from "@vela/shared";
import { formatWorkDuration } from "../lib/workDuration.js";

/**
 * 工具行的共用小块（从 ConversationRows 抽出，避免两条工具行渲染路径
 * 各写一遍，同时让 ConversationRows 回到行数上限内）。
 *
 * 对应 ZCode `ToolCallBlocks/` 下各 renderer 共享的 `shared.ts` 职责：
 * 状态判定、耗时显示与输入摘要都是"行怎么读"，不是"行怎么画"。
 */

export type ToolRow = ConversationRowOf<"toolCall">;

export function isRunningStatus(status: ToolRow["status"]): boolean {
  return (
    status === "inputStreaming" ||
    status === "pendingApproval" ||
    status === "running"
  );
}

/**
 * 运行中工具的耗时（ZCode 进度指示器的宿主化最小版：Vela 协议没有
 * `ToolProgress.fraction`，用 startedAt 秒级计时给用户"还在跑"的实时反馈；
 * 结束后的时长由轮状态行统一呈现，不在每行重复）。
 */
export function ToolElapsedTime({ startedAt }: { startedAt: number | undefined }) {
  const [elapsedMs, setElapsedMs] = useState(0);
  useEffect(() => {
    if (startedAt === undefined) return;
    const tick = () => setElapsedMs(Math.max(0, Date.now() - startedAt));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);

  if (startedAt === undefined || elapsedMs < 1000) return null;
  return (
    <span className="shrink-0 font-mono text-ui-caption text-[var(--color-foreground-subtlest)] tabular-nums">
      {formatWorkDuration(elapsedMs)}
    </span>
  );
}
