import { cn } from "../lib/cn.js";
import type { PinnedAgentRow } from "../lib/agentRowPinning.js";
import type { OpenSubagentSideTabRequest } from "../lib/sidePaneTabs.js";
import { ConversationRowView } from "./ConversationRows.js";

/**
 * 折叠区外的 Agent 工具行（ZCode `ConversationAgentToolCallRow` 独立 render item）。
 * 用户要能随时看到子代理过程并点开右侧面板，因此这些行不参与统计折叠。
 *
 * 修复原因：只把工具行移出折叠区而不传 `subagentRow`，行上的 childSessionId
 * 会退化成 output 文本兜底，表现为"看得见但点不开右侧面板"。这里把配对结果
 * 一并交给 `ConversationRowView`，与折叠区内的 Agent 行走同一条数据链。
 */
export function PinnedAgentRowsView({
  rows,
  hasLeadingContent,
  onOpenChildSession,
}: {
  rows: PinnedAgentRow[];
  hasLeadingContent: boolean;
  onOpenChildSession?: (request: OpenSubagentSideTabRequest) => void;
}) {
  if (rows.length === 0) return null;
  return (
    <div className={cn("flex flex-col", hasLeadingContent && "mt-5")}>
      {rows.map(({ row, subagentRow }) => (
        <ConversationRowView
          key={row.rowId}
          row={row}
          subagentRow={subagentRow}
          onOpenChildSession={onOpenChildSession}
        />
      ))}
    </div>
  );
}
