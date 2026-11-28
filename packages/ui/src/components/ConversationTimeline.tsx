import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ArrowDown, ChevronRight, LoaderCircle } from "lucide-react";
import type {
  ConversationRow,
  ConversationRowOf,
  TurnHeaderRow,
} from "@vela/shared";
import { cn } from "../lib/cn.js";
import { CONVERSATION_CONTENT_WIDTH_CLASS_NAME } from "../lib/conversationLayout.js";
import { useStickToBottom } from "../lib/useStickToBottom.js";
import { formatWorkDuration } from "../lib/workDuration.js";
import { t } from "../i18n/messages.js";
import {
  AssistantTextActions,
  ConversationRowView,
  ToolCallRow,
  ToolGroupRow,
  type ToolGroupRowItem,
} from "./ConversationRows.js";
import { CollapsiblePanel } from "./ui/collapsible.js";
import { Button } from "./ui/button.js";
import { ConversationTurnNavigator } from "./ConversationTurnNavigator.js";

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
  ConversationRowOf<"turnHeader"> | ConversationRowOf<"userInput">
>;

interface TurnGroup {
  key: string;
  header?: TurnHeaderRow;
  rows: ConversationRow[];
}

type WorkEntry =
  | { kind: "row"; row: WorkRow }
  | { kind: "toolGroup"; key: string; rows: ToolGroupRowItem[] };

/** 距顶部多近算"到顶"，自动触发补拉历史（ZCode timelineScrollAnchor 同类阈值）。 */
const LOAD_OLDER_TRIGGER_PX = 80;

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
}: {
  rows: ConversationRow[];
  /** 仅在 rows 为空时渲染。草稿首页由 Workbench 的 hero 布局接管，可为 null。 */
  emptyState?: React.ReactNode;
  /**
   * 滚动视口尾部的输入区 dock（权限审批条 + composer）。
   *
   * 对齐 ZCode v4 `ConversationTimeline` 的 `bottomDock`：输入区与消息共用同一个
   * 滚动容器并 `sticky bottom-0`，滚动条覆盖到输入框底部，主列宽度也由同一套
   * `conversationLayout` 决定。把 composer 放在时间线外面会让这两者脱节。
   */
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
  const pendingAnchorRef = useRef<number | null>(null);
  const hasOlderRef = useRef(hasOlder);
  const loadingOlderRef = useRef(loadingOlder);
  hasOlderRef.current = hasOlder;
  loadingOlderRef.current = loadingOlder;

  const triggerLoadOlder = useCallback(() => {
    const element = scroller.current;
    if (!element || !onLoadOlder) return;
    if (!hasOlderRef.current || loadingOlderRef.current) return;
    // 记录触发时的内容高度：前插完成后按高度差平移 scrollTop（锚定）。
    pendingAnchorRef.current = element.scrollHeight;
    onLoadOlder();
  }, [onLoadOlder, scroller]);

  // 到顶触发（ZCode timelineScrollAnchor 的宿主化最小版）：滚到顶部附近
  // 自动补拉一页；按钮是同一入口，覆盖内容不足一屏滚不动的情形。
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const onScroll = () => {
      if (element.scrollTop > LOAD_OLDER_TRIGGER_PX) return;
      triggerLoadOlder();
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => element.removeEventListener("scroll", onScroll);
  }, [scroller, triggerLoadOlder]);

  // 前插锚定：拿到更早历史后按高度差平移 scrollTop，阅读位置不跳。
  useLayoutEffect(() => {
    const recorded = pendingAnchorRef.current;
    if (recorded === null) return;
    pendingAnchorRef.current = null;
    const element = scroller.current;
    if (!element) return;
    element.scrollTop += Math.max(0, element.scrollHeight - recorded);
  }, [rows, scroller]);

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

  if (rows.length === 0) {
    // 空时间线也必须占满剩余高度：返回 null 会让同级的 composer 贴到面板顶部。
    // ZCode 的非居中空态同样保留 `min-h-0 flex-1` 的占位（emptyState 可为空）。
    if (!emptyState) {
      return (
        <div className="flex min-h-0 flex-1 items-start justify-center px-4 py-6">
          {showWorking ? <WorkingIndicator startedAt={null} /> : null}
        </div>
      );
    }
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        {emptyState}
      </div>
    );
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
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
        <div className="flex min-h-full flex-col">
          {/* 宽度照 ZCode：内容列自己决定宽度，轮容器只负责内边距与轮间距。
            写死 max-w-3xl 会让宽窗口下正文永远停在 720px，侧栏收起也不变宽。 */}
          <div
            className={cn(
              "relative mx-auto flex w-full flex-col",
              CONVERSATION_CONTENT_WIDTH_CLASS_NAME,
            )}
          >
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
                showWorking={showWorking && index === turns.length - 1}
              />
            ))}
          </div>

          {hasBottomDock ? (
            <div ref={dockRef} className="sticky bottom-0 z-20 mt-auto w-full">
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

function groupIntoTurns(rows: ConversationRow[]): TurnGroup[] {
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

  return turns;
}

function TurnSection({
  turn,
  showWorking,
}: {
  turn: TurnGroup;
  showWorking: boolean;
}) {
  const header = turn.header;
  const userRows = turn.rows.filter(
    (row): row is ConversationRowOf<"userInput"> => row.kind === "userInput",
  );
  const workRows = turn.rows.filter(
    (row): row is WorkRow =>
      row.kind !== "userInput" && row.kind !== "turnHeader",
  );
  const running = header?.state === "running" || workRows.some(isRowRunning);

  // 只有「轮内最后一行就是正文」才把它当作最终正文；最后一行是工具调用时，
  // ZCode 会把整轮历史默认展开（否则用户看不到任何内容，只剩一条状态行）。
  const lastWorkRow = workRows.at(-1);
  const finalText =
    !running && lastWorkRow?.kind === "assistantText" ? lastWorkRow : undefined;
  const historyRows = finalText ? workRows.slice(0, -1) : workRows;
  // ZCode 的 forced-open 轮（无最终正文 / 运行中 / 中断 / 失败）不允许收起：
  // 这些轮没有折叠区之外的内容，一旦收起整轮就只剩一条状态行，用户会以为内容丢了。
  // `assistantHistoryDefaultOpen` 在 ZCode 里同样是 OR 进 open 的硬门。
  const forcedOpen =
    header === undefined ||
    running ||
    header.state === "completedInterrupted" ||
    header.state === "failed" ||
    (finalText === undefined && workRows.length > 0);
  const defaultOpen = forcedOpen;

  const [historyOpen, setHistoryOpen] = useState(defaultOpen);
  useEffect(() => {
    setHistoryOpen(defaultOpen);
  }, [defaultOpen, turn.key]);

  // forcedOpen 必须直接进可见性判定，不能只依赖 historyOpen 的初始值：
  // 用户先收起、轮状态随后变成中断/失败，或 HMR 保活了旧 state 时，
  // 仅靠 useEffect 复位会让内容永久隐藏且没有可点的入口。
  const showHistory = running || forcedOpen || historyOpen;
  // ZCode 的显示条件是 workStatus，而不是"有工作行"：一轮只有耗时、没有
  // 可渲染行时也应该给"已工作 N"；冷快照缺 header 的情况暂不伪造状态行。
  const showStatus =
    !running &&
    header !== undefined &&
    (workRows.length > 0 ||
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
      {userRows.map((row) => (
        <ConversationRowView key={row.rowId} row={row} />
      ))}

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
              <WorkItems rows={historyRows} />
            </CollapsiblePanel>
          ) : null}
          {finalText ? (
            <div
              className={cn(
                "group/text-actions flex flex-col",
                (showStatus || historyRows.length > 0) && "mt-5",
              )}
            >
              <ConversationRowView row={finalText} />
              {/* 操作行只挂完成轮的最终正文（ZCode state=complete 才渲染、挂轮尾）；
                  流式中的正文不显示，避免复制到半截内容。 */}
              {!running && finalText.state !== "streaming" ? (
                <div className="mt-1">
                  <AssistantTextActions row={finalText} />
                </div>
              ) : null}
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
    </section>
  );
}

/** 轮尾工作指示：ZCode `ChatLoading` 的文案与计时口径。 */
function WorkingIndicator({ startedAt }: { startedAt: number | null }) {
  const [elapsedMs, setElapsedMs] = useState(0);

  useEffect(() => {
    if (startedAt === null) return;
    const tick = () => setElapsedMs(Math.max(0, Date.now() - startedAt));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);

  return (
    <div
      role="status"
      className="inline-flex w-fit animate-in items-center gap-2 text-ui-base text-[var(--color-foreground-subtle)] fade-in-0 duration-200 motion-reduce:animate-none"
    >
      <LoaderCircle
        className="size-4 shrink-0 animate-spin"
        strokeWidth={2}
        aria-hidden="true"
      />
      <span className="animated-gradient-text">
        {t("chat.loading.working")}
      </span>
      {startedAt !== null ? (
        <span className="font-mono text-ui-caption text-[var(--color-foreground-subtlest)] tabular-nums">
          {formatWorkDuration(elapsedMs)}
        </span>
      ) : null}
    </div>
  );
}

/** 轮状态行：对齐 ZCode `AssistantHistoryStatus` 的左对齐文案 + 底部分隔线。 */
function TurnHistoryStatus({
  header,
  open,
  collapsible,
  onToggle,
}: {
  header: TurnHeaderRow;
  open: boolean;
  collapsible: boolean;
  onToggle: () => void;
}) {
  const label = workStatusLabel(header);
  const content = (
    <>
      <span className="truncate">{label}</span>
      {collapsible ? (
        <ChevronRight
          aria-hidden="true"
          className={cn(
            "size-4 shrink-0 text-[var(--color-foreground-subtlest)] opacity-70 transition-transform duration-200",
            open ? "rotate-90" : "rotate-0",
          )}
          strokeWidth={2}
        />
      ) : null}
    </>
  );

  return (
    <div className="flex w-full flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border)]/50 pb-2">
      {collapsible ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="group/history-message inline-flex max-w-full items-center gap-2 text-left text-ui-base text-[var(--color-foreground-subtle)] transition-colors focus-visible:outline-none"
        >
          {content}
        </button>
      ) : (
        <span className="inline-flex max-w-full items-center gap-2 text-ui-base text-[var(--color-foreground-subtle)]">
          {content}
        </span>
      )}
    </div>
  );
}

function workStatusLabel(header: TurnHeaderRow): string {
  if (header.state === "completedInterrupted") return t("chat.history.stopped");
  // ZCode 的失败轮 workStatus 仍是 completed，状态行照常显示"已工作 N"；
  // 失败细节由强制展开的工具行/错误行呈现，不在状态行重复贴"失败"。
  const durationMs =
    header.activeMs ??
    (header.endedAt !== undefined
      ? Math.max(0, header.endedAt - header.startedAt)
      : header.modelDurationMs);
  if (durationMs !== undefined && durationMs > 0) {
    return t("chat.history.workedFor", {
      duration: formatWorkDuration(durationMs),
    });
  }
  return t("chat.history.worked");
}

function isRowRunning(row: WorkRow): boolean {
  switch (row.kind) {
    case "assistantText":
    case "reasoning":
      return row.state === "streaming";
    case "toolCall":
      return (
        row.status === "inputStreaming" ||
        row.status === "pendingApproval" ||
        row.status === "running"
      );
    case "timelineMarker":
      return row.marker.status === "running";
    case "unreadable":
      return false;
  }
}

function WorkItems({ rows }: { rows: WorkRow[] }) {
  const entries = useMemo(() => groupWorkRows(rows), [rows]);
  return (
    <div className="flex w-full flex-col gap-1" data-conversation-work-items="">
      {entries.map((entry) =>
        entry.kind === "toolGroup" ? (
          <ToolGroupRow key={entry.key} rows={entry.rows} />
        ) : (
          <ConversationRowView key={entry.row.rowId} row={entry.row} />
        ),
      )}
    </div>
  );
}

/** 连续工具调用折叠成统计行（ZCode `ConsecutiveSummaryGroup` 同构）。 */
function groupWorkRows(rows: WorkRow[]): WorkEntry[] {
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
