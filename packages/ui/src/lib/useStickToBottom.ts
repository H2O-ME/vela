import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  anchorActionAfterContentChange,
  initialFollowing,
  isScrollAtBottom,
  reconcileFollowingForContentAnchor,
  timelineKeyboardScrollIntent,
  timelineTouchScrollIntent,
  timelineWheelScrollIntent,
  type TimelineUserScrollIntent,
} from "./timelineScrollAnchor.js";
import {
  canReleasePendingScrollRestore,
  readChatSessionScrollMemoryState,
  resolveChatSessionScrollRestoreTop,
  saveChatSessionScrollMemoryState,
  type ChatSessionScrollMemoryState,
} from "./chatSessionScrollMemory.js";

/**
 * 时间线贴底跟随（照 ZCode `v4/ConversationTimeline.tsx` + `timelineScrollAnchor.ts`）。
 *
 * 三条铁律（ZCode `docs/ui/chat-scroll-bottom-pinning.md`）：
 * - `following` 表达**用户滚动权**，不是瞬时几何快照：只有真实用户输入能改它；
 *   程序化贴底、测高补偿产生的 scroll 事件只更新几何账目。
 * - 用户上滚必须在 scroll 事件到达前就**立刻**解除跟随（`wheel`/`touch`/键盘捕获），
 *   否则同一帧里的内容 commit 会拿着过期的 following=true 把视口拽回底部。
 * - 内容 commit 贴底前先对账（`reconcileFollowingForContentAnchor`），
 *   未观察的上滚同样解除跟随。
 *
 * 会话级滚动记忆（`chatSessionScrollMemory`，workspace+session 键，200 LRU）：
 * `scrollTop` + 是否贴底，切会话不继承上一个会话的阅读位置。旧本地 Map 已退役。
 */

/** 内容宽度过渡的 settle 窗口（ZCode `CONTENT_WIDTH_RESIZE_SETTLE_MS` 同值）。 */
const CONTENT_WIDTH_RESIZE_SETTLE_MS = 120;

export function useStickToBottom(
  /** 内容 commit 依赖（行数组或行数）：每次变化都视作一次内容增长。 */
  dependency: unknown,
  /** 滚动记忆键：workspace+session 组合键（见 Timeline 的 build）；null = 不记忆。 */
  memoryKey: string | null,
) {
  const ref = useRef<HTMLDivElement>(null);
  const stickRef = useRef(initialFollowing());
  const keyRef = useRef<string | null>(memoryKey);
  // `following` 是 stickRef 的渲染镜像：按钮可见性需要 React 状态，
  // 而滚动回调在事件里必须读同步值（setState 不会立刻更新 ref 的读取方）。
  const [following, setFollowing] = useState(initialFollowing());
  // 用户滚动意图（wheel/touch/键盘）与"已账目"的 scrollTop：内容 commit
  // 贴底前用它对账，防止 commit 拿着过期的 following 吞掉用户刚发起的上滚。
  const intentRef = useRef<TimelineUserScrollIntent>("none");
  const lastObservedScrollTopRef = useRef(0);
  const touchClientYRef = useRef<number | null>(null);
  /** 内容列宽度变化中：宽度过渡会重排，此时贴底会把阅读位置抖回底部。 */
  const contentWidthChangingRef = useRef(false);
  /**
   * 待落地的恢复意图（照 ZCode `pendingRestore`）：快照未到/内容不足时挂起，
   * 内容 commit 时用原始目标位置重试；用户真实滚动即放弃意图（不跟用户抢）。
   */
  const pendingRestoreRef = useRef<ChatSessionScrollMemoryState | null>(null);

  const commitFollowing = useCallback((next: boolean) => {
    if (stickRef.current === next) return;
    stickRef.current = next;
    setFollowing(next);
  }, []);

  const saveScrollMemory = useCallback((element: HTMLElement) => {
    if (!keyRef.current) return;
    saveChatSessionScrollMemoryState(keyRef.current, {
      scrollTop: element.scrollTop,
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
      wasPinnedToBottom: stickRef.current,
      updatedAt: Date.now(),
    });
  }, []);

  // 用户输入捕获（capture 阶段）：向上滚动**先**拿走滚动权，再等 scroll 事件。
  // ZCode `markUserScrollIntent` 同顺序，否则终态 layout effect 会立刻贴回去。
  useEffect(() => {
    const element = ref.current;
    if (!element) return;

    const detachOnAway = (intent: TimelineUserScrollIntent): void => {
      if (intent === "none") return;
      intentRef.current = intent;
      if (
        intent === "awayFromBottom" &&
        element.scrollHeight > element.clientHeight
      ) {
        commitFollowing(false);
      }
    };
    const onWheel = (event: WheelEvent) => {
      detachOnAway(timelineWheelScrollIntent(event.deltaY));
    };
    const onTouchStart = (event: TouchEvent) => {
      touchClientYRef.current = event.touches[0]?.clientY ?? null;
    };
    const onTouchMove = (event: TouchEvent) => {
      const previous = touchClientYRef.current;
      const next = event.touches[0]?.clientY;
      touchClientYRef.current = next ?? null;
      if (previous !== null && next !== undefined) {
        detachOnAway(timelineTouchScrollIntent(previous, next));
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      detachOnAway(
        timelineKeyboardScrollIntent({
          key: event.key,
          shiftKey: event.shiftKey,
          editableTarget:
            target?.tagName === "INPUT" ||
            target?.tagName === "TEXTAREA" ||
            target?.isContentEditable === true,
        }),
      );
    };
    // 拖动滚动条不产生 wheel / touch / 按键：命中滚动容器自身（空白或滚动条）
    // 的 pointerdown 记一次"方向未知"意图，交给 scroll 事件按落点判定。
    // ZCode `onPointerDownCapture` 的同一判定（target === currentTarget）。
    const onPointerDown = (event: PointerEvent) => {
      if (event.target !== event.currentTarget) return;
      intentRef.current = "unknown";
    };
    element.addEventListener("wheel", onWheel, { passive: true });
    element.addEventListener("touchstart", onTouchStart, { passive: true });
    element.addEventListener("touchmove", onTouchMove, { passive: true });
    element.addEventListener("keydown", onKeyDown, true);
    element.addEventListener("pointerdown", onPointerDown, { passive: true });
    return () => {
      element.removeEventListener("wheel", onWheel);
      element.removeEventListener("touchstart", onTouchStart);
      element.removeEventListener("touchmove", onTouchMove);
      element.removeEventListener("keydown", onKeyDown, true);
      element.removeEventListener("pointerdown", onPointerDown);
    };
  }, [commitFollowing]);

  // scroll 事件只记几何账目 + 用户真实滚动后按落点重判跟随权。
  // 判定依据是"最近一次用户意图"：程序化贴底产生的 scroll 不改 following。
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const onScroll = () => {
      const intent = intentRef.current;
      intentRef.current = "none";
      // 用户真实滚动即放弃待恢复意图（不跟用户抢位置；照 ZCode 恢复后让权）。
      if (intent !== "none" && pendingRestoreRef.current) {
        pendingRestoreRef.current = null;
      }
      lastObservedScrollTopRef.current = element.scrollTop;
      if (intent !== "none") {
        // 真实用户滚动后按**落点**重判（ZCode `resolveFollowingAfterScroll`）：
        // 滚回底部 48px 内立即恢复跟随；否则解除。比只看方向更准——
        // 惯性滚动收尾停在底部附近时应当重新跟随。
        commitFollowing(
          isScrollAtBottom({
            scrollTop: element.scrollTop,
            scrollHeight: element.scrollHeight,
            clientHeight: element.clientHeight,
          }),
        );
      }
      saveScrollMemory(element);
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      element.removeEventListener("scroll", onScroll);
      // 卸载前把最后位置留给所属会话，切回来时能恢复。
      saveScrollMemory(element);
    };
  }, [commitFollowing, saveScrollMemory]);

  // 切会话：没有记忆时按贴底处理，绝不能沿用上一个会话的 stickRef
  // （否则在 A 里向上翻过，切到 B 会停在 B 的顶部）。
  // 非贴底记忆若当前内容高度还够不着目标位置（快照未到/首批 rows 不足），
  // 先不写被 clamp 的临时位置，把原始意图挂 pending，内容 commit 时再落地
  // （照 ZCode detached 恢复；修复4：临时 clamp 当最终锚点会丢真实阅读位置）。
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    keyRef.current = memoryKey;
    intentRef.current = "none";
    pendingRestoreRef.current = null;
    const saved = memoryKey
      ? readChatSessionScrollMemoryState(memoryKey)
      : null;
    const stick = saved ? (saved.wasPinnedToBottom ?? true) : initialFollowing();
    stickRef.current = stick;
    setFollowing(stickRef.current);
    if (saved && !stick) {
      const metrics = {
        clientHeight: element.clientHeight,
        scrollHeight: element.scrollHeight,
      };
      if (
        canReleasePendingScrollRestore(saved, metrics) ||
        element.scrollHeight <= element.clientHeight
      ) {
        element.scrollTop = resolveChatSessionScrollRestoreTop(saved, metrics);
      } else {
        pendingRestoreRef.current = saved;
        element.scrollTop = 0;
      }
    } else {
      element.scrollTop = element.scrollHeight;
    }
    lastObservedScrollTopRef.current = element.scrollTop;
  }, [memoryKey]);

  /**
   * 内容 commit 贴底（ZCode 主 effect 的宿主化版本）。
   *
   * `useLayoutEffect`：在浏览器绘制前写 scrollTop，避免用户看到一帧未贴底的内容。
   * - 先对账跟随权（同帧内的上滚意图 / 未观察上滚 → 解除）；
   * - 宽度变化中不贴底（`anchorActionAfterContentChange` 的 hold 分支）。
   */
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    // 恢复意图落地：内容 commit 后目标可达（或内容已高于保存时高度）才释放；
    // 先落 pending 位置再返回，不走下面的贴底逻辑（stick=false 本就不会贴底）。
    const pending = pendingRestoreRef.current;
    if (pending) {
      const metrics = {
        clientHeight: element.clientHeight,
        scrollHeight: element.scrollHeight,
      };
      if (canReleasePendingScrollRestore(pending, metrics)) {
        pendingRestoreRef.current = null;
        element.scrollTop = resolveChatSessionScrollRestoreTop(pending, metrics);
        lastObservedScrollTopRef.current = element.scrollTop;
      }
      return;
    }
    const reconciled = reconcileFollowingForContentAnchor({
      following: stickRef.current,
      metrics: {
        scrollTop: element.scrollTop,
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
      },
      lastObservedScrollTop: lastObservedScrollTopRef.current,
      userScrollIntent: intentRef.current,
    });
    intentRef.current = "none";
    commitFollowing(reconciled);
    if (
      anchorActionAfterContentChange(
        stickRef.current,
        contentWidthChangingRef.current,
      ) !== "stickToBottom"
    ) {
      return;
    }
    element.scrollTop = element.scrollHeight;
    lastObservedScrollTopRef.current = element.scrollTop;
  }, [dependency, commitFollowing]);

  /**
   * 视口高度 / 内容宽度变化（ZCode 的 viewport ResizeObserver 分支）。
   *
   * 起因：窗口 resize、侧栏折叠、审批条增高都会改变可用高度；贴底状态下
   * 若不对账，内容会被顶出视口却不跟随。
   *
   * 宽度变化不同：宽度过渡会连续重排，过渡中贴底会被下一帧再次推翻（抖动）。
   * 照 ZCode 用 120ms settle：过渡期间 `contentWidthChangingRef` 让内容 commit
   * 走 hold 分支，过渡结束后补一次贴底。
   */
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    let lastWidth = element.clientWidth;
    let lastHeight = element.clientHeight;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    const observer = new ResizeObserver(() => {
      const width = element.clientWidth;
      const height = element.clientHeight;
      const widthChanged = width !== lastWidth;
      const heightChanged = height !== lastHeight;
      lastWidth = width;
      lastHeight = height;
      if (!widthChanged && !heightChanged) return;
      const reconciled = reconcileFollowingForContentAnchor({
        following: stickRef.current,
        metrics: {
          scrollTop: element.scrollTop,
          scrollHeight: element.scrollHeight,
          clientHeight: element.clientHeight,
        },
        lastObservedScrollTop: lastObservedScrollTopRef.current,
        userScrollIntent: intentRef.current,
      });
      intentRef.current = "none";
      commitFollowing(reconciled);

      if (widthChanged) {
        contentWidthChangingRef.current = true;
        if (settleTimer !== null) clearTimeout(settleTimer);
        settleTimer = setTimeout(() => {
          settleTimer = null;
          contentWidthChangingRef.current = false;
          if (!stickRef.current) return;
          element.scrollTop = element.scrollHeight;
          lastObservedScrollTopRef.current = element.scrollTop;
        }, CONTENT_WIDTH_RESIZE_SETTLE_MS);
        return;
      }

      if (stickRef.current) {
        element.scrollTop = element.scrollHeight;
        lastObservedScrollTopRef.current = element.scrollTop;
      }
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      if (settleTimer !== null) clearTimeout(settleTimer);
      contentWidthChangingRef.current = false;
    };
  }, [commitFollowing]);

  /**
   * 主动解除贴底（轮导航跳转到历史 query 时）。
   *
   * 只赋值 scrollTop 不够：流式正文下一次 commit 会按 still-true 的 stickRef
   * 把视口拽回底部，跳转等于没发生。ZCode 的 `scrollToQuery` 同样先
   * `commitFollowing(false)` 再滚动。
   */
  const releaseFollowing = useCallback(() => {
    const element = ref.current;
    intentRef.current = "none";
    stickRef.current = false;
    setFollowing(false);
    if (element) saveScrollMemory(element);
  }, [saveScrollMemory]);

  // 贴底必须 instant（scrollTop 赋值）：smooth 的中间帧会被 scroll 判定误读为「离底」。
  // useCallback 稳定引用：订阅方（发送后贴底通道）不该每次渲染重建订阅。
  const scrollToBottom = useCallback(() => {
    const element = ref.current;
    if (!element) return;
    intentRef.current = "none";
    stickRef.current = true;
    setFollowing(true);
    element.scrollTop = element.scrollHeight;
    lastObservedScrollTopRef.current = element.scrollTop;
    saveScrollMemory(element);
  }, [saveScrollMemory]);

  return { ref, following, scrollToBottom, releaseFollowing };
}
