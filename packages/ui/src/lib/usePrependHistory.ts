import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import type { ConversationRow } from "@vela/shared";
import {
  historyPrefetchTriggerPx, prependScrollAdjustment, prependVirtualAnchorAdjustment,
  shouldTriggerLoadOlder, type PrependVirtualAnchor,
} from "./timelineScrollAnchor.js";

type Measurement = { key: string | number | bigint; start: number; end: number };
interface HistoryInput {
  rows: readonly ConversationRow[];
  scroller: RefObject<HTMLDivElement | null>;
  hasOlder: boolean;
  loadingOlder: boolean;
  onLoadOlder?: () => void;
  sessionId: string | null;
  virtualSize: number;
  following: RefObject<boolean>;
  virtualizer: {
    getVirtualItemForOffset(offset: number): Measurement | undefined;
    measurementsCache: readonly Measurement[];
  };
}

function captureAnchor(current: HistoryInput, element: HTMLElement): PrependVirtualAnchor | null {
  const top = element.scrollTop;
  const item = current.virtualizer.getVirtualItemForOffset(top);
  if (!item || top >= item.end) return null;
  return { key: String(item.key), start: item.start, offsetTop: item.start - top };
}

/** 对齐 ConversationTimeline 的稳定轮锚点，前插时旧轮可能已经离开虚拟窗口。 */
export function usePrependHistory(input: HistoryInput): () => void {
  const { rows, scroller, sessionId, virtualSize, following, loadingOlder, virtualizer } = input;
  const latest = useRef(input);
  const pending = useRef<{
    sessionId: string | null;
    firstRowId: number;
    virtualSize: number;
    height: number;
    anchor: PrependVirtualAnchor | null;
  } | null>(null);
  useLayoutEffect(() => { latest.current = input; });

  const trigger = useCallback(() => {
    const element = scroller.current;
    const current = latest.current;
    const firstRowId = current.rows[0]?.rowId;
    if (!element || pending.current || !current.onLoadOlder || !current.hasOlder || current.loadingOlder || firstRowId == null) return;
    pending.current = {
      sessionId: current.sessionId, firstRowId, virtualSize: current.virtualSize,
      height: element.scrollHeight, anchor: captureAnchor(current, element),
    };
    current.onLoadOlder();
  }, [scroller]);

  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const onScroll = () => {
      const current = latest.current;
      if (pending.current && current.loadingOlder) {
        // 网络请求在途时仍允许继续阅读，保留最后一次阅读位置。
        pending.current.anchor = captureAnchor(current, element);
        return;
      }
      if (!following.current && shouldTriggerLoadOlder({
        scrollTop: element.scrollTop, canLoadOlder: current.hasOlder, loadingOlder: current.loadingOlder,
        triggerPx: historyPrefetchTriggerPx(element.clientHeight),
      })) trigger();
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => element.removeEventListener("scroll", onScroll);
  }, [scroller, following, trigger]);

  const firstRowId = rows[0]?.rowId ?? null;
  useLayoutEffect(() => {
    const baseline = pending.current;
    const element = scroller.current;
    if (!baseline || !element) return;
    if (baseline.sessionId === sessionId && firstRowId === baseline.firstRowId && loadingOlder) {
      baseline.virtualSize = virtualSize;
      baseline.height = element.scrollHeight;
      return;
    }
    pending.current = null;
    if (baseline.sessionId !== sessionId || following.current || firstRowId == null || firstRowId >= baseline.firstRowId) return;
    const anchor = baseline.anchor;
    const match = anchor && virtualizer.measurementsCache.find((item) => String(item.key) === anchor.key);
    const adjustment = anchor && match
      ? prependVirtualAnchorAdjustment(anchor, { ...anchor, start: match.start }, element.scrollTop)
      : prependScrollAdjustment({
          prevFirstRowId: baseline.firstRowId, nextFirstRowId: firstRowId,
          prevTotalSize: virtualizer.measurementsCache.length ? baseline.virtualSize : baseline.height,
          nextTotalSize: virtualizer.measurementsCache.length ? virtualSize : element.scrollHeight,
        });
    if (adjustment) element.scrollTop += adjustment;
  }, [firstRowId, scroller, sessionId, virtualSize, following, loadingOlder, virtualizer]);
  return trigger;
}
