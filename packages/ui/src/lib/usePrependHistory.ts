import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import type { ConversationRow } from "@vela/shared";
import {
  historyPrefetchTriggerPx,
  shouldTriggerLoadOlder,
} from "./timelineScrollAnchor.js";

/**
 * 向上补拉历史：到顶预取 + 前插锚定（ZCode `ConversationTimeline` 的两段逻辑）。
 *
 * 抽成 hook 的原因：这两段共享同一份"触发时基线"状态，分散在组件里既过不了
 * 600 行上限，也让"何时记基线 / 何时补偿"两个决策离得太远。
 *
 * 前插锚定用**首行 id 是否变小**作为门，而不是"任意 rows 变化"：
 * 补拉在途期间流式 delta 也会改 rows，只按高度差补偿会把流式增长误当成前插，
 * 视口整体上跳（ZCode `prependScrollAdjustment` 同样要求 `nextFirstRowId < prevFirstRowId`）。
 */
export function usePrependHistory(input: {
  rows: readonly ConversationRow[];
  scroller: React.RefObject<HTMLDivElement | null>;
  hasOlder: boolean;
  loadingOlder: boolean;
  onLoadOlder?: () => void;
}): () => void {
  const { rows, scroller, hasOlder, loadingOlder, onLoadOlder } = input;
  const baselineRef = useRef<{
    firstRowId: number | null;
    scrollHeight: number;
  } | null>(null);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const hasOlderRef = useRef(hasOlder);
  const loadingOlderRef = useRef(loadingOlder);
  hasOlderRef.current = hasOlder;
  loadingOlderRef.current = loadingOlder;

  const trigger = useCallback(() => {
    const element = scroller.current;
    if (!element || !onLoadOlder) return;
    if (!hasOlderRef.current || loadingOlderRef.current) return;
    baselineRef.current = {
      firstRowId: rowsRef.current[0]?.rowId ?? null,
      scrollHeight: element.scrollHeight,
    };
    onLoadOlder();
  }, [onLoadOlder, scroller]);

  // 到顶触发（ZCode `shouldTriggerLoadOlder` + 两屏预取）。按钮是同一入口，
  // 覆盖"内容不足一屏滚不动、scroll 事件永不触发"的情形。
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const onScroll = () => {
      if (
        shouldTriggerLoadOlder({
          scrollTop: element.scrollTop,
          canLoadOlder: hasOlderRef.current,
          loadingOlder: loadingOlderRef.current,
          triggerPx: historyPrefetchTriggerPx(element.clientHeight),
        })
      ) {
        trigger();
      }
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => element.removeEventListener("scroll", onScroll);
  }, [scroller, trigger]);

  useLayoutEffect(() => {
    const baseline = baselineRef.current;
    if (baseline === null) return;
    const element = scroller.current;
    if (!element) return;
    const firstRowId = rows[0]?.rowId ?? null;
    // 尚未前移（请求在途 / 返回空页）：保留基线，等真正前插或窗口被替换。
    if (baseline.firstRowId === null || firstRowId === baseline.firstRowId) {
      return;
    }
    baselineRef.current = null;
    // 窗口被整体替换（resync / 切会话）时首行不是"更早"，不做补偿。
    if (firstRowId === null || firstRowId >= baseline.firstRowId) return;
    element.scrollTop += Math.max(
      0,
      element.scrollHeight - baseline.scrollHeight,
    );
  }, [rows, scroller]);

  return trigger;
}
