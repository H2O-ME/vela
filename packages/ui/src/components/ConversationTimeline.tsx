import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, LoaderCircle } from "lucide-react";
import type { ConversationRow } from "@vela/shared";
import { cn } from "../lib/cn.js";
import type { OpenSubagentSideTabRequest } from "../lib/sidePaneTabs.js";
import { getConversationContentWidthClassName } from "../lib/conversationLayout.js";
import { useStickToBottom } from "../lib/useStickToBottom.js";
import { usePrependHistory } from "../lib/usePrependHistory.js";
import { timelineScrollRequests } from "../lib/timelineScrollRequests.js";
import { useLiveTurnLayout } from "./useLiveTurnLayout.js";
import { TurnSection } from "./ConversationTurnSection.js";
import { getTimelineView } from "../lib/conversationRowsPartition.js";
import {
  TimelineRowHeightCache,
  scopedHeightKey,
} from "../lib/timelineRowHeightCache.js";
import {
  shouldShowBackToBottom,
  shouldAdjustVirtualizerForItemSizeChange,
} from "../lib/timelineScrollAnchor.js";
import { t } from "../i18n/messages.js";
import { buildChatSessionScrollMemoryKey } from "../lib/chatSessionScrollMemory.js";
import { WorkingIndicator } from "./ConversationTurnStatus.js";

import { Button } from "./ui/button.js";
import { ConversationTurnNavigator } from "./ConversationTurnNavigator.js";

/** 历史轮虚拟化，尾轮和输入区保持在同一滚动容器的正常文档流内。 */
export function ConversationTimeline({
  rows,
  emptyState,
  bottomDock,
  sessionId = null,
  workspacePath = null,
  running = false,
  sessionLoading = false,
  promotingDraft = false,
  waitingForPermission = false,
  hasOlder = false,
  loadingOlder = false,
  onLoadOlder,
  onOpenFilePreview,
  onOpenChildSession,
  centeredEmptyLayout = false,
}: {
  rows: ConversationRow[];
  /** 工作区根路径（滚动记忆键的 workspace 段）；缺席退化为 session 键。 */
  workspacePath?: string | null;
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
  sessionLoading?: boolean;
  promotingDraft?: boolean;
  /** 权限请求已挂起时，审批条本身就是唯一的进度反馈，不再显示工作指示。 */
  waitingForPermission?: boolean;
  /** 快照尾部窗口之上还有更早历史（firstRowId 判定，ZCode hasOlderRows）。 */
  hasOlder?: boolean;
  /** 正在向上补拉历史（ZCode loadingOlder）。 */
  loadingOlder?: boolean;
  /** 请求向上补一页历史（store.loadOlder → Host rows/range）。 */
  onLoadOlder?: () => void;
  /** 文件变更行点击 → 打开右侧预览面板（ZCode onOpenCodeViewer 同职责）。 */
  onOpenFilePreview?: (
    relativePath: string,
    previewPatch?: { beforeContent: string | null; afterContent: string | null } | null,
  ) => void;
  /** Agent/Task 行 → 打开子会话只读时间线（ZCode agentSummaryAction 同职责）。 */
  onOpenChildSession?: (request: OpenSubagentSideTabRequest) => void;
}) {
  // 滚动记忆键（照 ZCode buildChatSessionScrollMemoryKey）：workspace+session。
  // 无 workspacePath 时退化为 session 键；草稿（无 session）为 null 不记忆。
  const scrollMemoryKey = useMemo(
    () =>
      buildChatSessionScrollMemoryKey({
        workspacePath: workspacePath ?? "",
        sessionId,
      }),
    [sessionId, workspacePath],
  );
  const {
    ref: scroller,
    following,
    scrollToBottom,
    releaseFollowing,
    contentRef,
    contentWidthChangingRef,
    stickRef,
  } = useStickToBottom(scrollMemoryKey);
  const hasBottomDock = Boolean(bottomDock);
  const showWorking = running && !waitingForPermission;
  const { virtualizedUnits, liveUnit, liveUnitIndex } = getTimelineView(rows);
  const historyQueries = useMemo(() => {
    const positions = new Map<number, number>();
    virtualizedUnits.forEach((turn, index) => {
      if (turn.header?.origin === "backgroundResult" || turn.header?.origin === "goalContinuation") return;
      for (const row of turn.rows) if (row.kind === "userInput") positions.set(row.rowId, index);
    });
    return positions;
  }, [virtualizedUnits]);
  const liveQueryCount = liveUnit?.header?.origin === "backgroundResult" || liveUnit?.header?.origin === "goalContinuation" ? 0 :
    liveUnit?.rows.filter((row) => row.kind === "userInput").length ?? 0;
  const queryCount = historyQueries.size + liveQueryCount;
  const useVirtualHistory = !centeredEmptyLayout && virtualizedUnits.length > 0;
  const sessionKey = sessionId ?? "draft";
  const heightCacheRef = useRef<TimelineRowHeightCache | null>(null);
  if (heightCacheRef.current === null) {
    heightCacheRef.current = new TimelineRowHeightCache();
  }
  const { liveTailRef, dockRef } = useLiveTurnLayout({
    sessionKey, sessionLoading, promotingDraft, liveUnit, heightCache: heightCacheRef.current, hasBottomDock,
  });
  const getItemKey = useCallback(
    (index: number) => scopedHeightKey(sessionKey, virtualizedUnits[index]?.key) ?? index,
    [sessionKey, virtualizedUnits],
  );
  const estimateSize = useCallback(
    (index: number) => heightCacheRef.current!.estimate(
      scopedHeightKey(sessionKey, virtualizedUnits[index]?.key), 180,
    ),
    [sessionKey, virtualizedUnits],
  );
  const measureElement = useCallback(
    (element: Element, entry: ResizeObserverEntry | undefined) => {
      const height =
        entry?.borderBoxSize?.[0]?.blockSize ??
        entry?.contentRect.height ??
        element.getBoundingClientRect().height;
      const indexAttr = element.getAttribute("data-index");
      const unit =
        indexAttr === null
          ? undefined
          : virtualizedUnits[Number(indexAttr)];
      const cacheKey = scopedHeightKey(sessionKey, unit?.key);
      if (cacheKey !== undefined) {
        heightCacheRef.current?.set(cacheKey, Math.round(height));
      }
      return Math.round(height);
    },
    [sessionKey, virtualizedUnits],
  );
  // 加载入口和加载提示使用同一高度。虚拟偏移包含它，行内定位再扣除一次。
  const scrollMargin = hasOlder || loadingOlder ? 48 : 0;
  const virtualizer = useVirtualizer({
    count: virtualizedUnits.length,
    scrollMargin,
    getScrollElement: () => scroller.current,
    estimateSize,
    overscan: 2,
    getItemKey,
    measureElement,
    enabled: useVirtualHistory,
    // 窗口缩放时 ResizeObserver 会按布局帧连续回调；照 ZCode 合并到下一帧再测高提交。
    useAnimationFrameWithResizeObserver: true,
  });
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item) => {
    return shouldAdjustVirtualizerForItemSizeChange({
      suppressAdjustment: false,
      following: stickRef.current,
      contentWidthChanging: contentWidthChangingRef.current,
      itemEnd: item.end,
      scrollTop: virtualizer.scrollOffset ?? scroller.current?.scrollTop ?? 0,
    });
  };
  const virtualRows = virtualizer.getVirtualItems();
  const totalVirtualSize = virtualizer.getTotalSize();
  const [measuredLayoutRevision, commitMeasuredLayout] = useState(0);

  // 首帧同步测高（照 ZCode ConversationTimeline 的批量测高提交）：ResizeObserver 的
  // 测高提交默认晚一帧，首屏会先按估算高度绘制再跳一次（开屏一卡一顿）。这里在
  // 绘制前测完已挂载轮次并提交坐标，重渲染一次把布局与吸底一次落位。
  useLayoutEffect(() => {
    if (!useVirtualHistory) return;
    const root = scroller.current;
    if (!root) return;
    const nodes = root.querySelectorAll<HTMLElement>("[data-index]");
    if (nodes.length === 0) return;
    let changed = false;
    for (const node of nodes) {
      const index = Number(node.getAttribute("data-index"));
      const unit = virtualizedUnits[index];
      if (!unit || !Number.isFinite(index)) continue;
      const height = measureElement(node, undefined);
      const rendered = virtualRows.find((row) => row.index === index);
      if (!rendered || Math.abs(rendered.size - height) > 0.5) {
        virtualizer.resizeItem(index, height);
        changed = true;
      }
    }
    if (changed) commitMeasuredLayout((revision) => revision + 1);
    if (stickRef.current) scrollToBottom();
  }, [
    commitMeasuredLayout,
    measureElement,
    measuredLayoutRevision,
    scroller,
    scrollToBottom,
    stickRef,
    useVirtualHistory,
    virtualRows,
    virtualizedUnits,
    virtualizer,
  ]);

  // Navigator 几何（照 ZCode turnNavigatorVirtualItems 同形）：
  // 虚拟行 start/size + live tail 的覆盖区间。live tail 不进 virtualizer
  // 测高，size 给剩余滚动区（MAX_SAFE_INTEGER 截断总量），足够目录判定当前轮。
  const navigatorVirtualItems = useMemo(() => {
    const historyItems = virtualRows.map((row) => ({
      index: row.index,
      size: row.size,
      start: row.start,
    }));
    if (liveUnitIndex === null) return historyItems;
    return [
      ...historyItems,
      {
        index: liveUnitIndex,
        start: totalVirtualSize + scrollMargin,
        size: Number.MAX_SAFE_INTEGER - totalVirtualSize - scrollMargin,
      },
    ];
  }, [liveUnitIndex, totalVirtualSize, virtualRows, scrollMargin]);

  const jumpToQuery = useCallback(
    (rowId: number, behavior: ScrollBehavior) => {
      const element = scroller.current;
      if (!element) return;
      const targetIndex = historyQueries.get(rowId);
      if (targetIndex === undefined) {
        const target = liveTailRef.current?.querySelector<HTMLElement>(`[data-row-id="${rowId}"]`);
        if (!target) return;
        releaseFollowing();
        const top = element.scrollTop + target.getBoundingClientRect().top - element.getBoundingClientRect().top - 20;
        element.scrollTo({ top, behavior });
        return;
      }
      releaseFollowing();
      virtualizer.scrollToIndex(targetIndex, {
        align: "start",
        behavior: behavior === "smooth" ? "smooth" : "auto",
      });
    },
    [historyQueries, releaseFollowing, scroller, liveTailRef, virtualizer],
  );

  const triggerLoadOlder = usePrependHistory({
    sessionId,
    virtualizer,
    virtualSize: totalVirtualSize + scrollMargin,
    following: stickRef,
    rows,
    scroller,
    hasOlder,
    loadingOlder,
    ...(onLoadOlder ? { onLoadOlder } : {}),
  });

  // 只有挂载输入框的主会话消费发送请求，侧栏的子会话保留自己的阅读位置。
  useLayoutEffect(() => {
    if (!hasBottomDock) return;
    return timelineScrollRequests.subscribe((target) => {
      if (target === sessionId && !stickRef.current) scrollToBottom();
    });
  }, [hasBottomDock, sessionId, stickRef, scrollToBottom]);

  // 子会话首帧也保留滚动容器，后续增量沿用同一组监听器。

  const columnWidth = getConversationContentWidthClassName({ centeredEmptyLayout });
  return (
    // hasBottomDock 时根部 pb-4（ZCode ConversationTimeline 根节点同款）：
    // composer 卡片与面板下沿之间保留一圈呼吸空间，末尾内容不再贴着输入卡。
    // data-workspace-conversation-frame 是滚动条自动显隐的作用域声明
    // （ZCode 同名属性）：本面板内的滚动条默认透明，滚动/悬停才显色。
    <div
      data-workspace-conversation-frame=""
      className={cn(
        "relative flex min-h-0 flex-1 flex-col",
        hasBottomDock && !centeredEmptyLayout && "pb-4",
      )}
    >
      <div
        ref={scroller}
        data-following={following}
        // 滚动条出现/消失会改变内容列宽度并造成正文横向跳动；ZCode 用
        // `stable_both-edges` 预留两侧 gutter，消息列与 composer 的中线才不会
        // 相对 header 偏半个滚动条宽。
        className={cn(
          "min-h-0 flex-1 overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable_both-edges]",
          "@min-[864px]/conversation:mx-3",
        )}
      >
        {/* ZCode:2057 禁原生 scroll anchor：空态切换时 Chrome 会把 sticky composer 当锚点覆盖本层 scrollTop。 */}
        <div
          ref={contentRef}
          className={cn(
            "flex min-h-full flex-col",
            // 上下空白按 1 : φ 分配，高度不足时先收起空白，再让整个草稿区滚动。
            centeredEmptyLayout && "items-center py-5 before:flex-[0.618_1_0px] before:content-[''] after:flex-[1_1_0px] after:content-['']",
          )}
          style={{ overflowAnchor: "none" }}
        >
          <div className={cn("relative mx-auto flex min-w-0 flex-col", columnWidth, centeredEmptyLayout ? "shrink-0" : "flex-1")}>
            {rows.length === 0 && !hasBottomDock && showWorking && !emptyState && <WorkingIndicator startedAt={null} />}
            {rows.length === 0 && emptyState ? (
              <div className="flex w-full items-center justify-center">{emptyState}</div>
            ) : null}
            {/* 顶部补拉入口（文案照 ZCode zh-CN）：加载中给 spinner，否则给按钮。
              按钮同时兜底"内容不足一屏滚不动、scroll 事件永不触发"的情形。 */}
            {scrollMargin > 0 && (
              <div className="flex shrink-0 items-center justify-center" style={{ height: scrollMargin }}>
                {loadingOlder ? (
                  <span role="status" className="flex items-center gap-2 text-ui-caption text-foreground-subtlest">
                    <LoaderCircle className="size-3.5 motion-safe:animate-spin" aria-hidden />
                    {t("chat.history.loadingOlderMessages")}
                  </span>
                ) : (
                  <Button variant="ghost" size="xs" onClick={() => { releaseFollowing(); triggerLoadOlder(); }}>
                    {t("chat.history.loadOlderMessages")}
                  </Button>
                )}
              </div>
            )}
            {useVirtualHistory && (
              <div className="relative w-full shrink-0" style={{ height: totalVirtualSize }}>
                {virtualRows.map((virtualRow) => {
                  const unit = virtualizedUnits[virtualRow.index];
                  if (!unit) return null;
                  return (
                    <div key={virtualRow.key} ref={virtualizer.measureElement} data-index={virtualRow.index}
                      className="absolute left-0 top-0 w-full" style={{ transform: `translateY(${virtualRow.start - scrollMargin}px)` }}>
                      <TurnSection turn={unit} sessionId={sessionId} showWorking={false}
                        onOpenFilePreview={onOpenFilePreview} onOpenChildSession={onOpenChildSession} />
                    </div>
                  );
                })}
              </div>
            )}
            {liveUnit && (
              <div ref={liveTailRef} key={`${sessionKey}:${liveUnit.key}`} data-live-turn="" className="relative w-full shrink-0">
                <TurnSection turn={liveUnit} sessionId={sessionId} showWorking={showWorking}
                  onOpenFilePreview={onOpenFilePreview} onOpenChildSession={onOpenChildSession} />
              </div>
            )}
          </div>

          {hasBottomDock ? (
            <div ref={dockRef} className={cn("pointer-events-none z-20 flex w-full shrink-0 justify-center", !centeredEmptyLayout && "sticky bottom-0")}>
              <div className={cn("pointer-events-auto relative min-w-0", columnWidth)}>
                {/* 对齐 ZCode：解除跟随后在 composer 上方居中显示「滚动到底部」。
                  切会话时 following 复位为 true（见 useStickToBottom 的 layout effect）。 */}
                {shouldShowBackToBottom(following, rows.length) ? (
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

      {queryCount >= 2 && <ConversationTurnNavigator
        history={virtualizedUnits}
        liveUnit={liveUnit}
        scrollerRef={scroller}
        onReleaseFollowing={releaseFollowing}
        virtualItems={useVirtualHistory ? navigatorVirtualItems : undefined}
        onJumpToQuery={useVirtualHistory ? jumpToQuery : undefined}
      />}
    </div>
  );
}


