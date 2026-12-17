import { memo, useMemo } from "react";
import {
  isSubagentDispatchToolName,
  type ConversationRow,
  type ConversationRowOf,
} from "@vela/shared";
import { cn } from "../lib/cn.js";
import type { OpenSubagentSideTabRequest } from "../lib/sidePaneTabs.js";
import { pairSubagentRows } from "../lib/subagentRowPairing.js";
import { splitPinnedAgentRows } from "../lib/agentRowPinning.js";
import { PinnedAgentRowsView } from "./PinnedAgentRowsView.js";
import { isRowRunning, isVisibleWorkRow } from "../lib/conversationRowVisibility.js";
import type { TurnGroup } from "../lib/turnGroups.js";
import {
  AssistantTextActions,
  BackgroundResultMessage,
  ConversationRowView,
  usePersistedToolOpen,
} from "./ConversationRows.js";
import {
  ToolGroupRow,
  type ToolGroupRowItem,
} from "./ConversationToolGroup.js";
import { CollapsiblePanel } from "./ui/collapsible.js";
import { ConversationFileSummary } from "./ConversationFileSummary.js";
import {
  TurnHistoryStatus,
  WorkingIndicator,
} from "./ConversationTurnStatus.js";

/**
 * 轮区块（从 ConversationTimeline.tsx 拆出 —— 单文件超出架构 600 行上限；
 * Timeline 只保留滚动/虚拟化骨架，轮内渲染归这里）。
 */

type WorkRow = Exclude<
  ConversationRow,
  | ConversationRowOf<"turnHeader">
  | ConversationRowOf<"userInput">
  | ConversationRowOf<"systemReminder">
>;

type WorkEntry =
  | { kind: "row"; row: WorkRow }
  | { kind: "toolGroup"; key: string; rows: ToolGroupRowItem[] };

/** 轮区块。流式帧只替换 delta 触及的行；逐项比对行引用后整轮 bail out
 * （ZCode ConversationTurnGroup 的 memo 边界），让每帧派生与轮数解耦。 */
export const TurnSection = memo(
  function TurnSection({
    turn,
    sessionId,
    showWorking,
    onOpenFilePreview,
    onOpenChildSession,
  }: {
    turn: TurnGroup;
    sessionId: string | null;
    showWorking: boolean;
    onOpenFilePreview?: (
      relativePath: string,
      previewPatch?: { beforeContent: string | null; afterContent: string | null } | null,
    ) => void;
    onOpenChildSession?: (request: OpenSubagentSideTabRequest) => void;
  }) {
    const header = turn.header;
    const userRows = turn.rows.filter(
      (row): row is ConversationRowOf<"userInput"> => row.kind === "userInput" &&
        header?.origin !== "goalContinuation" && (row.text.length > 0 || !!row.attachments?.length),
    );
    const workRows = turn.rows.filter(
      (row): row is WorkRow =>
        row.kind !== "userInput" && row.kind !== "turnHeader" && row.kind !== "systemReminder",
    );
    // 压缩标记是轮边界，不随「历史折叠」隐藏：收起历史后仍要能看到
    // "上下文已压缩"这条事实（ZCode 的分隔线同样独立于折叠区）。
    const markerRows = workRows.filter(
      (row): row is ConversationRowOf<"timelineMarker"> =>
        row.kind === "timelineMarker",
    );
    const contentRows = workRows.filter((row) => row.kind !== "timelineMarker");
    // provider 的空白正文段（只有换行）在协议里是真实行，但不可见：
    // 渲染与分组都必须跳过，否则会撑出多余间距并切断工具组（见 lib 注释）。
    const visibleRows = contentRows.filter(isVisibleWorkRow);
    // 子代理可以比父轮活得更久，不能因此一直展开已结束的父轮。
    const running = header ? header.state === "running" : contentRows.some(isRowRunning);
    // 尾段正文从第一个可见字符起留在折叠区外，完成时不会卸载并重建 Markdown。
    const lastWorkRow = visibleRows.at(-1);
    const finalText = lastWorkRow?.kind === "assistantText" ? lastWorkRow : undefined;
    // 复制按钮复制整轮正文，而不是最后一段（ZCode `resolveAssistantCopyText`）：
    // 模型常在同一轮里「文字 → 工具 → 文字」，只取最后一段会丢前半段回答。
    const turnCopyText = running || !finalText ? undefined : visibleRows
      .filter(
        (row): row is ConversationRowOf<"assistantText"> =>
          row.kind === "assistantText",
      )
      .map((row) => row.text)
      .join("\n\n");
    // Agent 工具行 pin 到折叠区外（ZCode 独立 render item），始终可见。
    const { pinned: pinnedAgentItems, history: historyRows } = splitPinnedAgentRows(visibleRows, finalText);
    // 没有正文、仍在等待操作或异常结束的轮保留现场。只在有收纳内容时显示状态入口。
    const abnormal = header?.state === "completedInterrupted" || header?.state === "failed";
    // 流式文字后还可能追加工具。在轮次结束前保留工作区，避免反复收起和撑开。
    const forcedOpen = running || !header || !finalText || abnormal || historyRows.some(isRowRunning);
    const reasoningOnly = historyRows.length === 1 && historyRows[0]?.kind === "reasoning";
    const [historyOpen, setHistoryOpen] = usePersistedToolOpen(`history:${sessionId}:${turn.key}`);
    // 只有一行思考时，沿用这行自己的折叠开关，避免再套一层「已工作」。
    const showHistory = reasoningOnly || forcedOpen || historyOpen;
    const canToggleHistory = !reasoningOnly && historyRows.length > 0 && !forcedOpen;
    const showStatus = !!header && (canToggleHistory || abnormal || (!running && !finalText && !reasoningOnly && visibleRows.length > 0));
    const showIndicator = showWorking && running && !showStatus && !finalText &&
      (userRows.length > 0 || visibleRows.length > 0 || header?.origin === "goalContinuation") && !visibleRows.some(isRowRunning);

    return (
      <section
        className={cn(
          "relative mx-auto flex w-full min-w-0 flex-col gap-5 px-4 pb-5 @md/conversation:px-6",
          userRows.length > 0 && header?.origin !== "backgroundResult" ? "pt-14" : "pt-0",
        )}
      >
        {userRows.map((row) =>
          // 后台结果轮的输入行是 `<task-notification>` XML，不是用户写的消息：
          // 渲染为中性结果卡（ZCode ConversationBackgroundResultWork 同判据：
          // header.origin === "backgroundResult"）。直接画成右对齐气泡会让
          // 人以为是自己发的。
          header?.origin === "backgroundResult" ? (
            <BackgroundResultMessage key={row.rowId} row={row} />
          ) : (
            <ConversationRowView
              key={row.rowId}
              row={row}
              onOpenChildSession={onOpenChildSession}
            />
          ),
        )}

        {visibleRows.length > 0 || showStatus || showIndicator ? (
          <div className="group/assistant-turn flex w-full min-w-0 flex-col [&>*+*:not(.vela-collapsible)]:mt-5">
            {showStatus && header ? (
              <TurnHistoryStatus
                header={header}
                open={showHistory}
                collapsible={canToggleHistory}
                onToggle={() => setHistoryOpen((value) => !value)}
              />
            ) : null}

            {historyRows.length > 0 ? (
              // 间距放进动画层（ZCode 同款）：折叠到 0 后元素仍在，
              // 若用外层 gap，收起末帧卸载时会再少一个 gap，状态行↔正文跳 20px。
              <CollapsiblePanel open={showHistory} contentClassName={showStatus ? "pt-5" : undefined}>
                <div onClickCapture={(event) => {
                  // 用户正查看某一步时，正文到来不能把外层历史收走。
                  if (running && event.target instanceof Element && event.target.closest('button[aria-expanded="false"]')) {
                    setHistoryOpen(true);
                  }
                }}>
                  <WorkItems
                    rows={historyRows}
                    running={running && !finalText}
                    onOpenChildSession={onOpenChildSession}
                  />
                </div>
              </CollapsiblePanel>
            ) : null}
            <PinnedAgentRowsView
              rows={pinnedAgentItems}
              onOpenChildSession={onOpenChildSession}
            />
            {finalText ? (
              <div data-final-answer={finalText.rowId} className="min-w-0">
                <ConversationRowView
                  key={finalText.rowId}
                  row={finalText}
                  onOpenChildSession={onOpenChildSession}
                />
              </div>
            ) : null}
            {/* ConversationTurnGroup：文件卡属于本轮回答，复制和时间始终排在卡片之后。 */}
            {!running && header?.fileChanges && sessionId ? (
              <ConversationFileSummary
                key={sessionId + "/" + header.turnId}
                sessionId={sessionId}
                header={header}
                onOpenFilePreview={onOpenFilePreview}
              />
            ) : null}
            {!running && finalText && finalText.state !== "streaming" ? (
              <AssistantTextActions row={finalText} copyText={turnCopyText} />
            ) : null}
            {showIndicator ? (
              <div className="flex [&:not(:first-child)]:mt-3!">
                <WorkingIndicator startedAt={header?.startedAt ?? null} />
              </div>
            ) : null}
          </div>
        ) : null}

        {/* 压缩 marker 按行序渲染在轮尾（ZCode `case "timelineMarker"` 同职责：
          行分发按 rows 顺序，不提升）。运行时把 marker 追加到上一轮末尾
          （session-compactor「marker 属于上一轮」），提升到用户气泡后会让
          分隔线插进轮中间，看起来像把上一条消息和它的回答隔开。 */}
        {markerRows.map((row) => (
          <ConversationRowView
            key={row.rowId}
            row={row}
            onOpenChildSession={onOpenChildSession}
          />
        ))}
      </section>
    );
  },
  // memo 比较器：行对象由 store 不可变更新（delta 只换被触的行），
  // 引用逐项相等即整轮未变。header/回调/运行态任一变化都要重渲。
  (prev, next) =>
    prev.sessionId === next.sessionId &&
    prev.showWorking === next.showWorking &&
    prev.onOpenFilePreview === next.onOpenFilePreview &&
    prev.onOpenChildSession === next.onOpenChildSession &&
    (prev.turn === next.turn || (
      prev.turn.key === next.turn.key && prev.turn.header === next.turn.header &&
      prev.turn.rows.length === next.turn.rows.length &&
      prev.turn.rows.every((row, index) => row === next.turn.rows[index])
    )),
);

const WorkItems = memo(function WorkItems({
  rows,
  running,
  onOpenChildSession,
}: {
  rows: WorkRow[];
  /** 本轮是否仍在运行（尾组翻滚摘要的边界条件，ZCode summaryBoundary.taskRunning）。 */
  running: boolean;
  onOpenChildSession?: (request: OpenSubagentSideTabRequest) => void;
}) {
  // 按 parentToolCallId 精确配对（ZCode buildAssistantWorkRenderItems），配对行合并进工具行。
  const pairing = useMemo(() => pairSubagentRows(rows), [rows]);
  const visibleRows = useMemo(
    () => rows.filter((row) => !(row.kind === "subagent" && pairing.claimedRowIds.has(row.rowId))),
    [rows, pairing],
  );
  // Agent 工具行始终独立成行（ZCode）：subagent 行只增强信息，不决定可见性。
  const agentToolRowIds = useMemo(
    () =>
      new Set(
        visibleRows
          .filter((row) => row.kind === "toolCall" && isSubagentDispatchToolName(row.toolName))
          .map((row) => row.rowId),
      ),
    [visibleRows],
  );
  const entries = useMemo(
    () => groupWorkRows(visibleRows, agentToolRowIds),
    [visibleRows, agentToolRowIds],
  );
  // 尾行 id（ZCode `SummaryGroupBoundaryContext.tailRowId`）：只有包含尾行的组
  // 在运行中轮里继续翻滚；后续边界出现即封闭前组，切回统计文案。
  const tailRowId = visibleRows.at(-1)?.rowId;
  return (
    <div className="flex w-full flex-col gap-1" data-conversation-work-items="">
      {entries.map((entry) =>
        entry.kind === "toolGroup" ? (
          <ToolGroupRow
            key={entry.key}
            rows={entry.rows}
            groupRunning={running && entry.rows.at(-1)?.rowId === tailRowId}
            onOpenChildSession={onOpenChildSession}
          />
        ) : (
          <ConversationRowView
            key={entry.row.rowId}
            row={entry.row}
            onOpenChildSession={onOpenChildSession}
            subagentRow={
              entry.row.kind === "toolCall"
                ? pairing.byToolRowId.get(entry.row.rowId)
                : undefined
            }
          />
        ),
      )}
    </div>
  );
}, (prev, next) => prev.running === next.running && prev.onOpenChildSession === next.onOpenChildSession &&
  prev.rows.length === next.rows.length && prev.rows.every((row, index) => row === next.rows[index]));

/** 连续工具调用折叠成统计行（ZCode `ConsecutiveSummaryGroup` 同构）。 */
function groupWorkRows(rows: WorkRow[], agentToolRowIds: ReadonlySet<number> = new Set()): WorkEntry[] {
  const entries: WorkEntry[] = [];
  let pending: ToolGroupRowItem[] = [];

  const flush = () => {
    if (pending.length === 0) return;
    if (pending.length === 1) {
      const only = pending[0];
      if (only) entries.push({ kind: "row", row: only });
    } else {
      const first = pending[0];
      // key 用 rowId：补页/前插不会改变行身份（toolCallId 只在工具行上存在）。
      entries.push({
        kind: "toolGroup",
        key: "grp_" + String(first?.rowId ?? 0),
        rows: pending,
      });
    }
    pending = [];
  };

  for (const row of rows) {
    // Agent 工具行是分组边界（ZCode），不折叠进统计组。
    if (row.rowId !== undefined && agentToolRowIds.has(row.rowId)) {
      flush();
      entries.push({ kind: "row", row });
      continue;
    }
    // 组成员 = reasoning + 可归类工具（ZCode `groupConsecutiveAssistantSummaries`）；
    // 思考-工具交替时只有一个组，模型"想一下调一下"不再被拆散。
    // 审批中的工具不进组、单独提行——审批是关键交互，不能被折叠进统计组。
    if (
      row.kind === "reasoning" ||
      (row.kind === "toolCall" && row.status !== "pendingApproval")
    ) {
      pending.push(row);
      continue;
    }
    flush();
    entries.push({ kind: "row", row });
  }
  flush();

  return entries;
}
