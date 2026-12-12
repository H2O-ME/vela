import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, LoaderCircle } from "lucide-react";
import type { ConversationRow } from "@vela/shared";
import { cn } from "../lib/cn.js";
import type { OpenSubagentSideTabRequest } from "../lib/sidePaneTabs.js";
import { CONVERSATION_CONTENT_WIDTH_CLASS_NAME } from "../lib/conversationLayout.js";
import { useStickToBottom } from "../lib/useStickToBottom.js";
import { usePrependHistory } from "../lib/usePrependHistory.js";
import { timelineScrollRequests } from "../lib/timelineScrollRequests.js";
import { groupIntoTurns, type TurnGroup } from "../lib/turnGroups.js";
import { TurnSection } from "./ConversationTurnSection.js";
import {
  getConversationRowsPartition,
  splitConversationTimelineLiveTail,
} from "../lib/conversationRowsPartition.js";
import {
  TimelineRowHeightCache,
  scopedHeightKey,
} from "../lib/timelineRowHeightCache.js";
import {
  prependScrollAdjustment,
  shouldAdjustVirtualizerForItemSizeChange,
} from "../lib/timelineScrollAnchor.js";
import { t } from "../i18n/messages.js";
import { buildChatSessionScrollMemoryKey } from "../lib/chatSessionScrollMemory.js";
import { WorkingIndicator } from "./ConversationTurnStatus.js";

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

/** 距顶部多近算"到顶"（阈值定义在 timelineScrollAnchor，这里只做触发）。 */

export function ConversationTimeline({
  rows,
  emptyState,
  bottomDock,
  sessionId = null,
  workspacePath = null,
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
  } = useStickToBottom(rows, scrollMemoryKey);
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

  // ── 虚拟化（照 ZCode ConversationTimeline 装配） ──
  // 历史轮进虚拟列表（overscan 2 轮），最后一轮留 normal-flow live tail：
  // 流式长高时 live tail 不经 ResizeObserver 滞后回填，底部不跳。
  // centeredEmptyLayout（草稿居中）不进虚拟化——轮数通常为 0/1 且布局依赖
  // flex 居中 spacer，虚拟偏移会打乱居中（ZCode 同样在空态走非虚拟分支）。
  const useVirtualHistory = !centeredEmptyLayout && turns.length > 1;
  const partition = useMemo(
    () => getConversationRowsPartition(turns),
    [turns],
  );
  const { virtualizedUnits, liveUnit } = useMemo(
    () =>
      useVirtualHistory
        ? splitConversationTimelineLiveTail(partition, turns)
        : { virtualizedUnits: [] as TurnGroup[], liveUnit: null as TurnGroup | null },
    [partition, turns, useVirtualHistory],
  );
  const sessionKey = sessionId ?? "draft";
  const heightCacheRef = useRef<TimelineRowHeightCache | null>(null);
  if (heightCacheRef.current === null) {
    heightCacheRef.current = new TimelineRowHeightCache();
  }
  const virtualizedUnitsRef = useRef(virtualizedUnits);
  virtualizedUnitsRef.current = virtualizedUnits;
  const getItemKey = useCallback(
    (index: number) => virtualizedUnitsRef.current[index]?.key ?? index,
    [],
  );
  const estimateSize = useCallback(
    (index: number) =>
      heightCacheRef.current?.estimate(
        scopedHeightKey(sessionKey, virtualizedUnitsRef.current[index]?.key),
        scroller.current?.clientHeight || 72,
      ) ?? 72,
    [sessionKey, scroller],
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
          : virtualizedUnitsRef.current[Number(indexAttr)];
      const cacheKey = scopedHeightKey(sessionKey, unit?.key);
      if (cacheKey !== undefined) {
        heightCacheRef.current?.set(cacheKey, Math.round(height));
      }
      return Math.round(height);
    },
    [sessionKey],
  );
  const virtualizer = useVirtualizer({
    count: virtualizedUnits.length,
    getScrollElement: () => scroller.current,
    estimateSize,
    overscan: 2,
    getItemKey,
    measureElement,
    enabled: useVirtualHistory,
  });
  // following 的同步镜像（测高补偿裁决要在事件回调里读同步值）。
  const followingRefProxy = useRef(following);
  followingRefProxy.current = following;
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item) => {
    return shouldAdjustVirtualizerForItemSizeChange({
      suppressAdjustment: false,
      following: followingRefProxy.current,
      contentWidthChanging: false,
      itemEnd: item.end,
      scrollTop: virtualizer.scrollOffset ?? scroller.current?.scrollTop ?? 0,
    });
  };
  const virtualRows = virtualizer.getVirtualItems();
  const totalVirtualSize = virtualizer.getTotalSize();

  // Navigator 几何（照 ZCode turnNavigatorVirtualItems 同形）：
  // 虚拟行 start/size + live tail 的覆盖区间。live tail 不进 virtualizer
  // 测高，size 给剩余滚动区（MAX_SAFE_INTEGER 截断总量），足够目录判定当前轮。
  const navigatorVirtualItems = useMemo(() => {
    const historyItems = virtualRows.map((row) => ({
      index: row.index,
      size: row.size,
      start: row.start,
    }));
    if (!liveUnit) return historyItems;
    return [
      ...historyItems,
      {
        index: virtualizedUnits.length,
        start: totalVirtualSize,
        size: Number.MAX_SAFE_INTEGER - totalVirtualSize,
      },
    ];
  }, [liveUnit, totalVirtualSize, virtualRows, virtualizedUnits.length]);

  // query 行号 → 虚拟单元索引（跳转时 scrollToIndex 定位；live tail 索引为末尾）。
  const queryToUnitIndex = useMemo(() => {
    const map = new Map<number, number>();
    virtualizedUnits.forEach((unit, index) => {
      for (const row of unit.rows) {
        if (row.kind === "userInput") map.set(row.rowId, index);
      }
    });
    if (liveUnit) {
      for (const row of liveUnit.rows) {
        if (row.kind === "userInput") {
          map.set(row.rowId, virtualizedUnits.length);
        }
      }
    }
    return map;
  }, [liveUnit, virtualizedUnits]);

  const jumpToQuery = useCallback(
    (rowId: number, behavior: ScrollBehavior) => {
      releaseFollowing();
      const targetIndex = queryToUnitIndex.get(rowId);
      const element = scroller.current;
      if (targetIndex === undefined || !element) return;
      if (targetIndex >= virtualizedUnits.length) {
        // live tail：在普通流里，直接滚到底部即定位到尾轮。
        element.scrollTop = element.scrollHeight;
        return;
      }
      virtualizer.scrollToIndex(targetIndex, {
        align: "start",
        behavior: behavior === "smooth" ? "smooth" : "auto",
      });
    },
    [queryToUnitIndex, releaseFollowing, scroller, virtualizedUnits.length, virtualizer],
  );

  // 前插补偿（虚拟化版）：首行 rowId 变小才平移，按虚拟总高差。
  // 既有轮按 turn key 缓存测量不重挂，前插只把总高撑高 delta。
  const prependBaselineRef = useRef<{ firstRowId: number | null; totalSize: number }>({
    firstRowId: null,
    totalSize: 0,
  });
  useLayoutEffect(() => {
    if (!useVirtualHistory) return;
    const element = scroller.current;
    const prev = prependBaselineRef.current;
    const nextFirstRowId = rows[0]?.rowId ?? null;
    const nextTotalSize = virtualizer.getTotalSize();
    const adjustment = prependScrollAdjustment({
      prevFirstRowId: prev.firstRowId,
      nextFirstRowId,
      prevTotalSize: prev.totalSize,
      nextTotalSize,
    });
    if (adjustment !== null && element) {
      element.scrollTop += adjustment;
    }
    prependBaselineRef.current = { firstRowId: nextFirstRowId, totalSize: nextTotalSize };
  });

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
            {useVirtualHistory ? (
              <>
                <div
                  className="relative w-full shrink-0"
                  style={{ height: totalVirtualSize }}
                >
                  {virtualRows.map((virtualRow) => {
                    const unit = virtualizedUnits[virtualRow.index];
                    if (!unit) return null;
                    return (
                      <div
                        key={unit.key}
                        ref={virtualizer.measureElement}
                        data-index={virtualRow.index}
                        className="absolute left-0 top-0 w-full"
                        style={{
                          transform: `translateY(${virtualRow.start}px)`,
                        }}
                      >
                        <TurnSection
                          turn={unit}
                          sessionId={sessionId}
                          showWorking={false}
                          onOpenFilePreview={onOpenFilePreview}
                          onOpenChildSession={onOpenChildSession}
                        />
                      </div>
                    );
                  })}
                </div>
                {liveUnit ? (
                  <TurnSection
                    turn={liveUnit}
                    sessionId={sessionId}
                    showWorking={showWorking}
                    onOpenFilePreview={onOpenFilePreview}
                    onOpenChildSession={onOpenChildSession}
                  />
                ) : null}
              </>
            ) : (
              turns.map((turn, index) => (
                <TurnSection
                  key={turn.key}
                  turn={turn}
                  sessionId={sessionId}
                  showWorking={showWorking && index === turns.length - 1}
                  onOpenFilePreview={onOpenFilePreview}
                  onOpenChildSession={onOpenChildSession}
                />
              ))
            )}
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
        virtualItems={useVirtualHistory ? navigatorVirtualItems : undefined}
        units={useVirtualHistory ? turns : undefined}
        onJumpToQuery={useVirtualHistory ? jumpToQuery : undefined}
      />
    </div>
  );
}


