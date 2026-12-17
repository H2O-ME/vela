import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { cn } from "../lib/cn.js";
import {
  buildTurnNavigatorItems,
  resolveActiveQueryRowId,
  resolveActiveUnitIndex,
  type TurnNavigatorItem,
} from "../lib/turnNavigator.js";
import type { TurnGroup } from "../lib/turnGroups.js";
import { t } from "../i18n/messages.js";

/**
 * 对话轮导航（照 ZCode `v4/ConversationTurnNavigator.tsx`）。
 *
 * 视觉与交互逐条对齐：
 * - 滚动视口左侧一条竖直 rail，每个用户 query 一条 24×10px 命中区 + 12×2px 横线；
 * - 横线以左端为原点缩放，hover/聚焦项形成「山峰」（2.6 / 1.7 / 1.25）；
 * - active 项用 foreground 色，其余 foreground-subtlest 且 0.58 透明度；
 * - hover 120ms 后右侧弹出摘要卡（用户预览 2 行、助手预览 3 行）；
 * - `enabled` 时容器宽度 < 864px 或 query < 2 时不显示。
 *
 * 虚拟历史按轮缓存目录，流式帧只提取尾轮摘要。背景通知不产生用户导航条目。
 */

const CONVERSATION_TURN_NAVIGATOR_MIN_WIDTH_PX = 864;

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return reduced;
}

function barVisualState(visualDistance: number | undefined): {
  colorTone: "focus" | "muted";
  opacity: number;
  scaleX: number;
} {
  if (visualDistance === undefined) {
    return { colorTone: "muted", opacity: 0.58, scaleX: 1 };
  }
  if (visualDistance === 0)
    return { colorTone: "focus", opacity: 1, scaleX: 2.6 };
  if (visualDistance === 1)
    return { colorTone: "muted", opacity: 0.86, scaleX: 1.7 };
  if (visualDistance === 2)
    return { colorTone: "muted", opacity: 0.72, scaleX: 1.25 };
  return { colorTone: "muted", opacity: 0.58, scaleX: 1 };
}

export interface TurnNavigatorVirtualItemGeometry {
  index: number;
  start: number;
  size: number;
}

function navigatorItemsForTurn(turn: TurnGroup, unitIndex: number): TurnNavigatorItem[] {
  if (turn.header?.origin === "backgroundResult" || turn.header?.origin === "goalContinuation") return [];
  const rows = turn.header ? [turn.header, ...turn.rows] : turn.rows;
  return buildTurnNavigatorItems(rows, {
    emptyAssistant: t("chat.turnNavigator.emptyAssistant"),
    runningAssistant: t("chat.turnNavigator.runningAssistant"),
    userFallback: t("chat.turnNavigator.userFallback"),
  }).map((item) => ({ ...item, unitIndex }));
}

interface NavigatorProps {
  history: TurnGroup[];
  scrollerRef: RefObject<HTMLDivElement | null>;
  /** 跳转前解除贴底，避免流式正文下一次提交把视口拽回底部。 */
  onReleaseFollowing?: () => void;
  enabled?: boolean;
  /**
   * 虚拟几何（ZCode `virtualItems` 同职责）：有值时 active 用
   * `resolveActiveUnitIndex` 二分判定，不再 querySelectorAll 全部锚点；
   * 跳转走 `onJumpToQuery`（scrollToIndex），DOM 不在场也能定位。
   */
  virtualItems?: TurnNavigatorVirtualItemGeometry[];
  /** 虚拟跳转入口；缺席时回退 DOM 锚点跳转（非虚拟路径）。 */
  onJumpToQuery?: (rowId: number, behavior: ScrollBehavior) => void;
}

export function ConversationTurnNavigator({ liveUnit, ...props }: NavigatorProps & { liveUnit: TurnGroup | null }) {
  const liveItems = useMemo(() => liveUnit ? navigatorItemsForTurn(liveUnit, props.history.length) : [],
    [liveUnit, props.history.length]);
  return <NavigatorRail {...props} liveItems={liveItems} />;
}

// 流式正文超过预览长度后，后续追加不再更新整列导航按钮。
const NavigatorRail = memo(function NavigatorRail({
  history, liveItems, scrollerRef, onReleaseFollowing, enabled = true, virtualItems, onJumpToQuery,
}: NavigatorProps & { liveItems: TurnNavigatorItem[] }) {
  const historyItems = useMemo(() => history.flatMap(navigatorItemsForTurn), [history]);
  const items = useMemo(() => historyItems.concat(liveItems), [historyItems, liveItems]);
  const prefersReducedMotion = usePrefersReducedMotion();
  const [activeRowId, setActiveRowId] = useState<number | undefined>(undefined);
  const [interactionItemIndex, setInteractionItemIndex] = useState<
    number | undefined
  >(undefined);
  const [cardIndex, setCardIndex] = useState<number | undefined>(undefined);
  const [cardPosition, setCardPosition] = useState<{
    top: number;
    left: number;
  } | null>(null);
  const railScrollRef = useRef<HTMLDivElement>(null);
  const anchorsRef = useRef<{
    elements: HTMLElement[];
    ids: ReadonlySet<number>;
  } | null>(null);
  const openTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const virtualMode = Boolean(virtualItems?.length);
  const queryIds = useMemo(
    () => virtualMode ? null : new Set(items.map((item) => item.rowId)),
    [items, virtualMode],
  );
  const activeItemIndex = useMemo(() => {
    if (activeRowId === undefined) return -1;
    return items.findIndex((item) => item.rowId === activeRowId);
  }, [activeRowId, items]);

  const clearTimers = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const closeCard = useCallback(() => {
    clearTimers();
    setCardIndex(undefined);
    setCardPosition(null);
  }, [clearTimers]);

  useEffect(() => clearTimers, [clearTimers]);

  const syncActive = useCallback(() => {
    const element = scrollerRef.current;
    if (!element) return;
    // 虚拟几何模式：用 virtualItems 二分判 active 单元，再映射到该单元首个 query。
    if (virtualMode && virtualItems) {
      const unitIndex = resolveActiveUnitIndex({
        items,
        virtualItems,
        scrollOffsetPx: element.scrollTop,
        viewportHeightPx: element.clientHeight,
      });
      if (unitIndex === undefined) return;
      const nextItem = items.find((item) => item.unitIndex === unitIndex);
      if (!nextItem) return;
      setActiveRowId((current) =>
        current === nextItem.rowId ? current : nextItem.rowId,
      );
      return;
    }
    if (!queryIds) return;
    let anchors = anchorsRef.current;
    if (
      !anchors ||
      anchors.ids !== queryIds ||
      anchors.elements.some((anchor) => !anchor.isConnected)
    ) {
      anchors = {
        ids: queryIds,
        elements: Array.from(
          element.querySelectorAll<HTMLElement>("[data-row-id]"),
        ).filter((node) => queryIds.has(Number(node.dataset.rowId))),
      };
      anchorsRef.current = anchors;
    }
    if (anchors.elements.length === 0) return;
    const viewportRect = element.getBoundingClientRect();
    const positions = [];
    for (const rowElement of anchors.elements) {
      const rowId = Number(rowElement.dataset.rowId);
      const rowRect = rowElement.getBoundingClientRect();
      const start = element.scrollTop + rowRect.top - viewportRect.top;
      positions.push({ rowId, start, end: start + rowRect.height });
    }
    const next = resolveActiveQueryRowId(
      positions,
      element.scrollTop,
      element.clientHeight,
    );
    setActiveRowId((current) => (current === next ? current : next));
  }, [items, queryIds, scrollerRef, virtualItems, virtualMode]);

  // 摘要文字增长不改变虚拟单元几何。只在结构或视口变化时重新定位。
  const syncRef = useRef(syncActive);
  useLayoutEffect(() => { syncRef.current = syncActive; }, [syncActive]);
  useLayoutEffect(() => {
    const element = scrollerRef.current;
    if (!element) return;
    const sync = () => syncRef.current();
    sync();
    element.addEventListener("scroll", sync, { passive: true });
    return () => element.removeEventListener("scroll", sync);
  }, [history, items.length, scrollerRef, virtualItems]);

  useEffect(() => {
    if (!enabled || activeItemIndex < 0 || items.length < 2) return;
    const rail = railScrollRef.current;
    if (!rail) return;
    const itemTop = activeItemIndex * 10;
    const itemBottom = itemTop + 10;
    if (itemTop < rail.scrollTop) rail.scrollTop = itemTop;
    else if (itemBottom > rail.scrollTop + rail.clientHeight) {
      rail.scrollTop = itemBottom - rail.clientHeight;
    }
  }, [activeItemIndex, enabled, items.length]);

  // 窗口缩放会让 fixed 卡片与把手脱节；直接关闭，等用户再次 hover。
  useEffect(() => {
    if (cardIndex === undefined) return;
    const onResize = () => closeCard();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [cardIndex, closeCard]);

  useEffect(() => {
    if (cardIndex === undefined) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeCard();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [cardIndex, closeCard]);

  const scheduleOpen = useCallback(
    (itemIndex: number, anchor: HTMLElement) => {
      clearTimers();
      setInteractionItemIndex(itemIndex);
      openTimerRef.current = window.setTimeout(() => {
        openTimerRef.current = null;
        const rect = anchor.getBoundingClientRect();
        setCardIndex(itemIndex);
        setCardPosition({
          left: Math.min(Math.max(8, rect.right + 8), window.innerWidth - 336),
          top: Math.max(8, Math.min(rect.top, window.innerHeight - 220)),
        });
      }, 120);
    },
    [clearTimers],
  );

  const scheduleClose = useCallback(() => {
    setInteractionItemIndex(undefined);
    clearTimers();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setCardIndex(undefined);
      setCardPosition(null);
    }, 80);
  }, [clearTimers]);

  const jumpToItem = useCallback(
    (item: TurnNavigatorItem, behavior: ScrollBehavior) => {
      // 虚拟模式：走 scrollToIndex（DOM 不在场也能定位）；否则回退锚点几何。
      if (onJumpToQuery) {
        onJumpToQuery(item.rowId, behavior);
        setActiveRowId(item.rowId);
        closeCard();
        return;
      }
      const element = scrollerRef.current;
      if (!element) return;
      onReleaseFollowing?.();
      const target = element.querySelector<HTMLElement>(
        `[data-row-id="${item.rowId}"]`,
      );
      if (!target) return;
      const top =
        element.scrollTop +
        target.getBoundingClientRect().top -
        element.getBoundingClientRect().top;
      if (behavior === "auto") element.scrollTop = top;
      else element.scrollTo({ top, behavior });
      setActiveRowId(item.rowId);
      closeCard();
    },
    [closeCard, onJumpToQuery, onReleaseFollowing, scrollerRef],
  );

  if (!enabled || items.length < 2) return null;

  const visualFocusItemIndex = interactionItemIndex;
  const cardItem = cardIndex === undefined ? undefined : items[cardIndex];

  return (
    <nav
      aria-label={t("chat.turnNavigator.label")}
      data-item-count={items.length}
      className="pointer-events-none invisible absolute inset-y-0 left-3 z-10 w-6 -translate-x-2 opacity-0 transition-[opacity,transform,visibility] duration-150 ease-out motion-reduce:transition-none @min-[864px]/conversation:visible @min-[864px]/conversation:translate-x-0 @min-[864px]/conversation:opacity-100"
    >
      <div
        ref={railScrollRef}
        // 只开放纵向滚动：hover 山峰横向放大后不能触发横向滚动条。
        className="pointer-events-auto absolute left-0 top-1/2 max-h-[calc(100%-6rem)] w-6 -translate-y-1/2 overflow-x-hidden overflow-y-auto py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        onPointerLeave={scheduleClose}
        onScroll={() => {
          setInteractionItemIndex(undefined);
          closeCard();
        }}
      >
        <div
          className="relative w-6"
          style={{ height: `${items.length * 10}px` }}
        >
          {items.map((item, itemIndex) => {
            const active = itemIndex === activeItemIndex;
            const visualDistance =
              visualFocusItemIndex === undefined
                ? undefined
                : Math.min(3, Math.abs(itemIndex - visualFocusItemIndex));
            const visual = barVisualState(visualDistance);
            const showScrollActiveColor =
              visualDistance === undefined && active;
            return (
              <div
                key={item.key}
                className="absolute left-0 top-0 h-2.5 w-6"
                style={{ transform: `translateY(${itemIndex * 10}px)` }}
              >
                <button
                  type="button"
                  aria-current={active ? "location" : undefined}
                  aria-label={t("chat.turnNavigator.jumpToQuery", {
                    index: String(itemIndex + 1),
                  })}
                  aria-posinset={itemIndex + 1}
                  aria-setsize={items.length}
                  data-item-index={itemIndex}
                  data-turn-id={item.turnId}
                  data-query-row-id={item.rowId}
                  data-active={active ? "true" : "false"}
                  data-running={item.isRunning ? "true" : "false"}
                  onBlur={() => setInteractionItemIndex(undefined)}
                  onClick={(event) =>
                    jumpToItem(item, prefersReducedMotion ? "auto" : "smooth")
                  }
                  onFocus={(event) =>
                    scheduleOpen(itemIndex, event.currentTarget)
                  }
                  onPointerEnter={(event) =>
                    scheduleOpen(itemIndex, event.currentTarget)
                  }
                  onPointerLeave={scheduleClose}
                  className="flex h-2.5 w-6 items-center justify-start rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-input-border-focused)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-background)]"
                >
                  {/* 横线固定左端向右伸长，避免居中缩放造成长短线错位。 */}
                  <span
                    className="zcode-turn-navigator-enter block"
                    aria-hidden="true"
                  >
                    <span
                      className={cn(
                        "block h-0.5 w-3 origin-left rounded-full transition-[height,opacity,transform,background-color] duration-150 ease-out motion-reduce:transition-none",
                        visual.colorTone === "focus" || showScrollActiveColor || item.isRunning
                          ? "bg-foreground"
                          : "bg-foreground-subtlest",
                      )}
                      style={{
                        opacity: showScrollActiveColor
                          ? 0.9
                          : item.isRunning
                            ? Math.max(visual.opacity, 0.72)
                            : visual.opacity,
                        transform: `scaleX(${Math.min(visual.scaleX, 2)})`,
                      }}
                    />
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {cardItem && cardPosition
        ? createPortal(
            <div
              role="tooltip"
              onPointerEnter={() => clearTimers()}
              onPointerLeave={scheduleClose}
              className="pointer-events-auto fixed z-50 w-80 max-w-[calc(100vw-2rem)] animate-in rounded-lg border border-border bg-popover p-3 text-foreground shadow-[var(--shadow-menu)] fade-in-0 zoom-in-95"
              style={{ top: cardPosition.top, left: cardPosition.left }}
            >
              <div className="space-y-2">
                <p className="line-clamp-2 whitespace-pre-line text-ui-base font-medium leading-5">
                  {cardItem.userPreview}
                </p>
                <p
                  className={cn(
                    "line-clamp-3 whitespace-pre-line text-ui-base leading-5",
                    cardItem.assistantPreviewKind === "text"
                      ? "text-[var(--color-foreground)]/80"
                      : "text-[var(--color-foreground-subtle)]",
                  )}
                >
                  {cardItem.assistantPreview}
                </p>
              </div>
            </div>,
            document.body,
          )
        : null}
    </nav>
  );
}, (previous, next) =>
  previous.history === next.history && previous.scrollerRef === next.scrollerRef &&
  previous.enabled === next.enabled && previous.virtualItems === next.virtualItems &&
  previous.onReleaseFollowing === next.onReleaseFollowing && previous.onJumpToQuery === next.onJumpToQuery &&
  previous.liveItems.length === next.liveItems.length && previous.liveItems.every((item, index) => {
    const other = next.liveItems[index];
    return other !== undefined && item.key === other.key && item.turnId === other.turnId &&
      item.unitIndex === other.unitIndex && item.rowId === other.rowId && item.isRunning === other.isRunning &&
      item.userPreview === other.userPreview && item.assistantPreview === other.assistantPreview &&
      item.assistantPreviewKind === other.assistantPreviewKind;
  }),
);

/** 供测试与布局断言使用：与 ZCode `CONVERSATION_TURN_NAVIGATOR_MIN_WIDTH_PX` 同值。 */
export const TURN_NAVIGATOR_MIN_WIDTH_PX =
  CONVERSATION_TURN_NAVIGATOR_MIN_WIDTH_PX;
