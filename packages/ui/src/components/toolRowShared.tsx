import type { ConversationRowOf } from "@vela/shared";
import { formatWorkDuration } from "../lib/workDuration.js";
import { useSecondClock } from "../lib/secondClock.js";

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
 * 工具摘要行里的细进度条（照 ZCode `ToolCallProgressIndicator` 的 indeterminate 分支）。
 *
 * Vela 协议没有 `ToolProgress.fraction`，恒走 indeterminate 扫光（1.2s）：
 * 用户看到的是「在动」的反馈而不是每秒一跳的死数字。CSS 见 styles.css 的
 * `.tool-call-progress-indeterminate`（含 reduced-motion 守卫）。
 * determinate 分支等协议补 fraction 后再接（见偏离清单登记）。
 */
export function ToolCallProgressIndicator() {
  return (
    <span
      data-testid="tool-call-progress"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={1}
      className="inline-flex min-w-0 shrink-0 items-center gap-2"
    >
      <span className="text-[var(--color-foreground-subtlest)]" aria-hidden="true">·</span>
      <span className="relative inline-block h-1 w-16 shrink-0 overflow-hidden rounded-full bg-[var(--color-surface-hover)]">
        <span className="tool-call-progress-indeterminate absolute inset-y-0 w-1/3 rounded-full bg-[var(--color-brand)]" />
      </span>
    </span>
  );
}

/**
 * 运行中工具的耗时（与进度条并存的秒级文本：进度条答「在动」，秒表答「跑了多久」）。
 * 结束后的时长由轮状态行统一呈现，不在每行重复。
 */
export function ToolElapsedTime({ startedAt }: { startedAt: number | undefined }) {
  const secondNow = useSecondClock(startedAt !== undefined);
  const elapsedMs =
    startedAt === undefined ? 0 : Math.max(0, secondNow - startedAt);

  if (startedAt === undefined || elapsedMs < 1000) return null;
  return (
    <span className="shrink-0 font-mono text-ui-caption text-[var(--color-foreground-subtlest)] tabular-nums">
      {formatWorkDuration(elapsedMs)}
    </span>
  );
}
