import { memo, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, LoaderCircle } from "lucide-react";
import {
  isSubagentDispatchToolName,
  type ConversationRow,
  type ConversationRowOf,
  type TurnHeaderRow,
} from "@vela/shared";
import { cn } from "../lib/cn.js";
import type { OpenSubagentSideTabRequest } from "../lib/sidePaneTabs.js";
import { pairSubagentRows } from "../lib/subagentRowPairing.js";
import { splitPinnedAgentRows } from "../lib/agentRowPinning.js";
import { PinnedAgentRowsView } from "./PinnedAgentRowsView.js";
import { CONVERSATION_CONTENT_WIDTH_CLASS_NAME } from "../lib/conversationLayout.js";
import { isRowRunning, isVisibleWorkRow } from "../lib/conversationRowVisibility.js";
import { useStickToBottom } from "../lib/useStickToBottom.js";
import { usePrependHistory } from "../lib/usePrependHistory.js";
import { timelineScrollRequests } from "../lib/timelineScrollRequests.js";
import { t } from "../i18n/messages.js";
import {
  AssistantTextActions,
  BackgroundResultMessage,
  ConversationRowView,
  ToolCallRow,
  ToolGroupRow,
  type ToolGroupRowItem,
} from "./ConversationRows.js";
import { CollapsiblePanel } from "./ui/collapsible.js";
import { Button } from "./ui/button.js";
import { ConversationTurnNavigator } from "./ConversationTurnNavigator.js";
import { ConversationFileSummary } from "./ConversationFileSummary.js";
import {
  TurnHistoryStatus,
  WorkingIndicator,
} from "./ConversationTurnStatus.js";

/**
 * 会话时间线。
 *
 * 渲染结构与 ZCode `v4/ConversationTurnGroup.tsx` 对齐：
 * - 以 turnHeader 为轮边界，轮与轮之间 20px，轮内工作项之间 4px；
 * - 已完成的轮先画一条「已工作 N」状态行（`AssistantHistoryStatus`），
 *   最终正文之前的思考/工具历史默认折叠，点状态行展开；
 * - 中断与失败的轮强制展开，避免把失败上下文藏起来（ZCode 同规则）；
 * - 最终正文本身永远可见，不随历史折叠。
 *
 * ZCode 的 turnHeader 只作为投影边界被 render unit 消费，不绘制可见行；
 * 旧实现把它画成居中分隔线并显示 token 数，是自造样式，这里移除。
 */

type WorkRow = Exclude<
  ConversationRow,
  | ConversationRowOf<"turnHeader">
  | ConversationRowOf<"userInput">
  // 系统提醒只在模型历史里可见（ZCode `uiVisibility: hidden` 同语义），
  // 不进工作项分组：它会被当成一条"工作行"撑出间距。
  | ConversationRowOf<"systemReminder">
>;

interface TurnGroup {
  key: string;
  header?: TurnHeaderRow;
  rows: ConversationRow[];
}

type WorkEntry =
  | { kind: "row"; row: WorkRow }
  | { kind: "toolGroup"; key: string; rows: ToolGroupRowItem[] };

/** 距顶部多近算"到顶"（阈值定义在 timelineScrollAnchor，这里只做触发）。 */

export function ConversationTimeline({
  rows,
  emptyState,
  bottomDock,
  sessionId = null,
  running = false,
  waitingForPermission = false,
  hasOlder = false,
  loadingOlder = false,
  onLoadOlder,
  onOpenFilePreview,
  onOpenChildSession,
  centeredEmptyLayout = false,
}: {
  rows: ConversationRow[];
  /** 仅在 rows 为空时渲染，可为 null。 */
  emptyState?: React.ReactNode;
  /** 草稿空态：emptyState 与 dock 整体居中（ZCode responsiveCenteredEmptyLayout），只摆位不重挂 composer。 */
  centeredEmptyLayout?: boolean;
  /** 滚动视口尾部的输入区 dock：与消息共用滚动容器和 sticky bottom-0（ZCode bottomDock）。 */
  bottomDock?: React.ReactNode;
  /** 会话 id：滚动位置按会话记忆，切会话不能继承上一个会话的阅读位置。 */
  sessionId?: string | null;
  /** 会话 control.phase === "running"（ZCode ChatLoading 的显示条件之一）。 */
  running?: boolean;
  /** 权限请求已挂起时，审批条本身就是唯一的进度反馈，不再显示工作指示。 */
  waitingForPermission?: boolean;
  /** 快照尾部窗口之上还有更早历史（firstRowId 判定，ZCode hasOlderRows）。 */
  hasOlder?: boolean;
  /** 正在向上补拉历史（ZCode loadingOlder）。 */
  loadingOlder?: boolean;
  /** 请求向上补一页历史（store.loadOlder → Host rows/range）。 */
  onLoadOlder?: () => void;
  /** 文件变更行点击 → 打开右侧预览面板（ZCode onOpenCodeViewer 同职责）。 */
  onOpenFilePreview?: (relativePath: string) => void;
  /** Agent/Task 行 → 打开子会话只读时间线（ZCode agentSummaryAction 同职责）。 */
  onOpenChildSession?: (request: OpenSubagentSideTabRequest) => void;
}) {
  const {
    ref: scroller,
    following,
    scrollToBottom,
    releaseFollowing,
  } = useStickToBottom(rows, sessionId);
  const dockRef = useRef<HTMLDivElement>(null);
  const hasBottomDock = Boolean(bottomDock);
  const turns = useMemo(() => groupIntoTurns(rows), [rows]);
  // 轮导航出现时正文整体右移 12px 避让把手（ZCode 同一条件：宽屏且至少 2 条 query）。
  const queryCount = useMemo(
    () =>
      rows.reduce(
        (count, row) => (row.kind === "userInput" ? count + 1 : count),
        0,
      ),
    [rows],
  );
  const showWorking = running && !waitingForPermission;
  const triggerLoadOlder = usePrependHistory({
    rows,
    scroller,
    hasOlder,
    loadingOlder,
    ...(onLoadOlder ? { onLoadOlder } : {}),
  });

  // 审批条出现、输入框自增高都会改变 dock 高度。dock 在滚动流里，
  // 不在底部时内容会被顶出视口；贴近底部时保持贴底（ZCode 同样跟随 dock 高度）。
  useEffect(() => {
    const dock = dockRef.current;
    const scrollElement = scroller.current;
    if (!dock || !scrollElement) return;
    const observer = new ResizeObserver(() => {
      const distance =
        scrollElement.scrollHeight -
        scrollElement.scrollTop -
        scrollElement.clientHeight;
      if (distance < 96) scrollElement.scrollTop = scrollElement.scrollHeight;
    });
    observer.observe(dock);
    return () => observer.disconnect();
  }, [hasBottomDock, scroller]);

  // 发送后贴底请求（ZCode `focusTimelineToLatest`）：composer 在 dock 里，
  // 通过模块级通道通知这里；没有订阅者时请求被丢弃。
  useEffect(
    () => timelineScrollRequests.subscribe(scrollToBottom),
    [scrollToBottom],
  );

  // 空时间线也渲染 dock（ZCode responsiveCenteredEmptyLayout）：草稿与会话共用同一 composer DOM，只切摆位不重挂。无 dock 的只读调用方沿用纯占位。
  if (rows.length === 0 && !hasBottomDock) {
    if (!emptyState) {
      return <div className="flex min-h-0 flex-1 items-start justify-center px-4 py-6">{showWorking ? <WorkingIndicator startedAt={null} /> : null}</div>;
    }
    return <div className="flex min-h-0 flex-1 items-center justify-center">{emptyState}</div>;
  }

  return (
    // hasBottomDock 时根部 pb-4（ZCode ConversationTimeline 根节点同款）：
    // composer 卡片与面板下沿之间保留一圈呼吸空间，末尾内容不再贴着输入卡。
    // data-workspace-conversation-frame 是滚动条自动显隐的作用域声明
    // （ZCode 同名属性）：本面板内的滚动条默认透明，滚动/悬停才显色。
    <div
      data-workspace-conversation-frame=""
      className={cn(
        "relative flex min-h-0 flex-1 flex-col",
        hasBottomDock && "pb-4",
      )}
    >
      <div
        ref={scroller}
        // 滚动条出现/消失会改变内容列宽度并造成正文横向跳动；ZCode 用
        // `stable_both-edges` 预留两侧 gutter，消息列与 composer 的中线才不会
        // 相对 header 偏半个滚动条宽。
        className={cn(
          "min-h-0 flex-1 overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable_both-edges]",
          queryCount >= 2 && "@min-[864px]/conversation:ml-3",
        )}
      >
        {/* ZCode:2057 禁原生 scroll anchor：空态切换时 Chrome 会把 sticky composer 当锚点覆盖本层 scrollTop。 */}
        <div
          className={cn(
            "flex min-h-full flex-col",
            centeredEmptyLayout && "items-center px-2 before:block before:min-h-[52px] before:w-full before:shrink before:basis-[29dvh] before:content-[''] after:block after:min-h-4 after:w-full after:flex-1 after:content-['']",
          )}
          style={{ overflowAnchor: "none" }}
        >
          <div className={cn("relative mx-auto flex w-full flex-col", centeredEmptyLayout ? "max-w-2xl shrink-0" : CONVERSATION_CONTENT_WIDTH_CLASS_NAME)}>
            {rows.length === 0 && emptyState ? (
              <div className="flex w-full items-center justify-center">{emptyState}</div>
            ) : null}
            {/* 顶部补拉入口（文案照 ZCode zh-CN）：加载中给 spinner，否则给按钮。
              按钮同时兜底"内容不足一屏滚不动、scroll 事件永不触发"的情形。 */}
            {loadingOlder ? (
              <div
                role="status"
                className="flex items-center justify-center gap-2 py-3 text-ui-caption text-[var(--color-foreground-subtlest)]"
              >
                <LoaderCircle
                  className="size-3.5 animate-spin"
                  strokeWidth={2}
                  aria-hidden="true"
                />
                {t("chat.history.loadingOlderMessages")}
              </div>
            ) : hasOlder ? (
              <div className="flex justify-center py-3">
                <Button variant="ghost" size="xs" onClick={triggerLoadOlder}>
                  {t("chat.history.loadOlderMessages")}
                </Button>
              </div>
            ) : null}
            {turns.map((turn, index) => (
              <TurnSection
                key={turn.key}
                turn={turn}
                sessionId={sessionId}
                showWorking={showWorking && index === turns.length - 1}
                onOpenFilePreview={onOpenFilePreview}
              />
            ))}
          </div>

          {hasBottomDock ? (
            <div ref={dockRef} className={cn("z-20 w-full", centeredEmptyLayout ? "mt-3 shrink-0" : "sticky bottom-0 mt-auto")}>
              <div className="relative">
                {/* 对齐 ZCode：解除跟随后在 composer 上方居中显示「滚动到底部」。
                  切会话时 following 复位为 true（见 useStickToBottom 的 layout effect）。 */}
                {!following ? (
                  <Button
                    variant="secondary"
                    size="icon"
                    aria-label={t("chat.scrollToBottom")}
                    title={t("chat.scrollToBottom")}
                    className="absolute bottom-full left-1/2 z-30 mb-4 -translate-x-1/2 rounded-full border-[0.5px] border-[var(--color-input-border)] bg-[var(--color-input)] shadow-[var(--shadow-composer-soft)]"
                    onClick={scrollToBottom}
                  >
                    <ArrowDown className="size-4" />
                  </Button>
                ) : null}
                {bottomDock}
              </div>
            </div>
          ) : null}
        </div>
      </div>

      <ConversationTurnNavigator
        rows={rows}
        scrollerRef={scroller}
        onReleaseFollowing={releaseFollowing}
      />
    </div>
  );
}

/**
 * 按轮分组，并复用引用未变化的轮次对象（照 ZCode
 * `conversationTurnRenderUnits` 的 history/tail 分区 + 按引用缓存）。
 *
 * 流式帧只有尾轮在变：逐行比对后，未变化的轮次直接复用上一帧的
 * `TurnGroup` 对象，`TurnSection` 的 memo 边界据此整轮 bail out，
 * 每帧派生成本与历史长度解耦。上一帧结果经模块级 WeakMap 按
 * rows 数组身份缓存——同一数组引用直接命中，换数组才增量比对。
 */
const turnsCache = new WeakMap<readonly ConversationRow[], TurnGroup[]>();

function sameTurnRows(a: TurnGroup, b: TurnGroup): boolean {
  if (a.header !== b.header) return false;
  if (a.rows.length !== b.rows.length) return false;
  for (let index = 0; index < a.rows.length; index += 1) {
    if (a.rows[index] !== b.rows[index]) return false;
  }
  return true;
}

function groupIntoTurns(rows: ConversationRow[]): TurnGroup[] {
  const cached = turnsCache.get(rows);
  if (cached) return cached;

  const turns: TurnGroup[] = [];
  let current: TurnGroup | null = null;

  for (const row of rows) {
    if (row.kind === "turnHeader") {
      // key 只依赖协议稳定的 turnId。旧实现把 header.rowId 拼进 key，
      // 冷快照先按 turnId 合成组、补页拿到 turnHeader 后 key 变化，
      // 整个 TurnSection 会重挂（折叠状态/动画/滚动锚点全部丢失）。
      // ZCode `conversationTurnRenderUnits.ts` 对 render unit key 有同一约束。
      current = { key: `turn:${row.turnId}`, header: row, rows: [] };
      turns.push(current);
      continue;
    }
    // 冷快照可能截掉 turnHeader：按 turnId 合成组，保证行不会丢失。
    if (!current || current.header?.turnId !== row.turnId) {
      current = { key: `turn:${row.turnId}`, rows: [] };
      turns.push(current);
    }
    current.rows.push(row);
  }

  // 与上一帧逐轮比对：内容逐行引用未变的轮次复用旧对象。
  // WeakMap 按数组身份缓存，新数组到来时以最近一次结果为基线。
  const previous = lastTurns;
  if (previous && previous.length === turns.length) {
    let reused = true;
    for (let index = 0; index < turns.length; index += 1) {
      const oldTurn = previous[index]!;
      const newTurn = turns[index]!;
      if (oldTurn.key === newTurn.key && sameTurnRows(oldTurn, newTurn)) {
        turns[index] = oldTurn;
      } else {
        reused = false;
      }
    }
    if (reused) turnsCache.set(rows, turns);
  }
  lastTurns = turns;
  turnsCache.set(rows, turns);
  return turns;
}

let lastTurns: TurnGroup[] | null = null;

/** 轮区块。流式帧只替换 delta 触及的行；逐项比对行引用后整轮 bail out
 * （ZCode ConversationTurnGroup 的 memo 边界），让每帧派生与轮数解耦。 */
const TurnSection = memo(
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
    onOpenFilePreview?: (relativePath: string) => void;
    onOpenChildSession?: (request: OpenSubagentSideTabRequest) => void;
  }) {
    const header = turn.header;
    const userRows = turn.rows.filter(
      (row): row is ConversationRowOf<"userInput"> => row.kind === "userInput",
    );
    const workRows = turn.rows.filter(
      (row): row is WorkRow =>
        row.kind !== "userInput" && row.kind !== "turnHeader",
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
    const running =
      header?.state === "running" || contentRows.some(isRowRunning);
    // 轮末正文才算最终正文（工具行结尾时 ZCode 默认展开整轮）。
    const lastWorkRow = visibleRows.at(-1);
    const finalText =
      !running && lastWorkRow?.kind === "assistantText" ? lastWorkRow : undefined;
    // 复制按钮复制整轮正文，而不是最后一段（ZCode `resolveAssistantCopyText`）：
    // 模型常在同一轮里「文字 → 工具 → 文字」，只取最后一段会丢前半段回答。
    const turnCopyText = visibleRows
      .filter(
        (row): row is ConversationRowOf<"assistantText"> =>
          row.kind === "assistantText",
      )
      .map((row) => row.text)
      .join("\n\n");
    // Agent 工具行 pin 到折叠区外（ZCode 独立 render item），始终可见。
    const { pinned: pinnedAgentItems, history: historyRows } = splitPinnedAgentRows(visibleRows, finalText);
    // forced-open 轮（无最终正文 / 运行中 / 异常终态）不允许收起（ZCode assistantHistoryDefaultOpen）。
    const forcedOpen =
      header === undefined ||
      running ||
      header.state === "completedInterrupted" ||
      header.state === "failed" ||
      (finalText === undefined && visibleRows.length > 0);
    const defaultOpen = forcedOpen;

    const [historyOpen, setHistoryOpen] = useState(defaultOpen);
    useEffect(() => {
      setHistoryOpen(defaultOpen);
    }, [defaultOpen, turn.key]);

    // forcedOpen 必须直接进可见性判定，不能只依赖 historyOpen 的初始值：
    // 收起后转异常态或 HMR 保活旧 state 时，必须让 forcedOpen 直接生效。
    const showHistory = running || forcedOpen || historyOpen;
    // ZCode 按 workStatus 显示：只有耗时没有可渲染行时也给"已工作 N"。
    const showStatus =
      !running &&
      header !== undefined &&
      (contentRows.length > 0 ||
        (header.endedAt !== undefined && header.endedAt > header.startedAt));
    const canToggleHistory = historyRows.length > 0 && !forcedOpen;
    // 轮尚在运行且没有可见工作行时，也要有进度反馈；否则隐藏 turnHeader 后
    // 用户第一次看到的是空白（ZCode 在轮尾渲染 ChatLoading）。
    const showIndicator = showWorking && running;

    return (
      <section
        className={cn(
          // ZCode ConversationTurnGroup：轮内容自带 px-4 / @md:px-6，宽度由时间线内容列决定。
          // 没有用户气泡的轮（冷快照从轮中段开始）不再留 pt-14，否则会叠出 56px 空白。
          "relative mx-auto flex w-full flex-col gap-5 px-4 pb-5 @md/conversation:px-6",
          userRows.length > 0 ? "pt-14" : "pt-0",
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

        {workRows.length > 0 || header || showIndicator ? (
          <div className="group/assistant-turn flex w-full flex-col">
            {showStatus && header ? (
              <TurnHistoryStatus
                header={header}
                open={historyOpen}
                collapsible={canToggleHistory}
                onToggle={() => setHistoryOpen((value) => !value)}
              />
            ) : null}

            {historyRows.length > 0 ? (
              // 间距放进动画层（ZCode 同款）：折叠到 0 后元素仍在，
              // 若用外层 gap，收起末帧卸载时会再少一个 gap，状态行↔正文跳 20px。
              <CollapsiblePanel open={showHistory} contentClassName="pt-5">
                <WorkItems
                  rows={historyRows}
                  onOpenChildSession={onOpenChildSession}
                />
              </CollapsiblePanel>
            ) : null}
            <PinnedAgentRowsView
              rows={pinnedAgentItems}
              hasLeadingContent={showStatus || historyRows.length > 0}
              onOpenChildSession={onOpenChildSession}
            />
            {finalText ? (
              <div
                className={cn(
                  "group/text-actions flex flex-col",
                  (showStatus || historyRows.length > 0 || pinnedAgentItems.length > 0) && "mt-5",
                )}
              >
                <ConversationRowView
                  row={finalText}
                  onOpenChildSession={onOpenChildSession}
                />
                {/* 操作行只挂完成轮的最终正文（ZCode state=complete 才渲染、挂轮尾）；
                  流式中的正文不显示，避免复制到半截内容。 */}
                {!running && finalText.state !== "streaming" ? (
                  <div className="mt-1">
                    <AssistantTextActions row={finalText} copyText={turnCopyText} />
                  </div>
                ) : null}
              </div>
            ) : null}
            {/* 轮尾文件变更卡（ZCode ConversationFileSummaryPanel 挂载位置：
              轮内容之后、工作指示之前）。运行中 header 还没有汇总值，
              这里只在终态出现。 */}
            {!running && header?.fileChanges && sessionId ? (
              <div className="mt-5">
                <ConversationFileSummary
                  key={sessionId + "/" + header.turnId}
                  sessionId={sessionId}
                  header={header}
                  onOpenFilePreview={onOpenFilePreview}
                />
              </div>
            ) : null}
            {showIndicator ? (
              <div
                className={cn(
                  "flex",
                  (showStatus ||
                    historyRows.length > 0 ||
                    finalText !== undefined) &&
                    "mt-3",
                )}
              >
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
    prev.turn.header === next.turn.header &&
    prev.turn.rows.length === next.turn.rows.length &&
    prev.turn.rows.every((row, index) => row === next.turn.rows[index]),
);

function WorkItems({
  rows,
  onOpenChildSession,
}: {
  rows: WorkRow[];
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
  return (
    <div className="flex w-full flex-col gap-1" data-conversation-work-items="">
      {entries.map((entry) =>
        entry.kind === "toolGroup" ? (
          <ToolGroupRow
            key={entry.key}
            rows={entry.rows}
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
}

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
