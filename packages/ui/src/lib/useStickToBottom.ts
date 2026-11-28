import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  initialFollowing,
  reconcileFollowingForContentAnchor,
  timelineKeyboardScrollIntent,
  timelineTouchScrollIntent,
  timelineWheelScrollIntent,
  type TimelineUserScrollIntent,
} from "./timelineScrollAnchor.js";

/**
 * 时间线贴底跟随（照 ZCode `v4/ConversationTimeline.tsx` 的 useStickToBottom +
 * `timelineScrollAnchor` 的对账模型宿主化移植）。
 *
 * 会话级滚动记忆：顶部位置 + 是否贴底（对齐 ZCode 的 `scrollMemoryKey`），
 * 切会话不能继承上一个会话的阅读位置。
 */

const scrollMemory = new Map<string, { top: number; stick: boolean }>();

export function useStickToBottom(
  dependency: unknown,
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

  useEffect(() => {
    const element = ref.current;
    if (!element) return;

    const onScroll = () => {
      lastObservedScrollTopRef.current = element.scrollTop;
      const distance =
        element.scrollHeight - element.scrollTop - element.clientHeight;
      stickRef.current = distance < 64;
      setFollowing((current) =>
        current === stickRef.current ? current : stickRef.current,
      );
      if (keyRef.current) {
        scrollMemory.set(keyRef.current, {
          top: element.scrollTop,
          stick: stickRef.current,
        });
      }
    };
    // 意图捕获照 ZCode：wheel 与 scrollTop 同向；touch 与手指位移反向；
    // 输入控件内的光标按键不算 timeline 滚动。
    const onWheel = (event: WheelEvent) => {
      intentRef.current = timelineWheelScrollIntent(event.deltaY);
    };
    const onTouchStart = (event: TouchEvent) => {
      touchClientYRef.current = event.touches[0]?.clientY ?? null;
    };
    const onTouchMove = (event: TouchEvent) => {
      const previous = touchClientYRef.current;
      const next = event.touches[0]?.clientY;
      touchClientYRef.current = next ?? null;
      if (previous !== null && next !== undefined) {
        intentRef.current = timelineTouchScrollIntent(previous, next);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      intentRef.current = timelineKeyboardScrollIntent({
        key: event.key,
        shiftKey: event.shiftKey,
        editableTarget:
          target?.tagName === "INPUT" ||
          target?.tagName === "TEXTAREA" ||
          target?.isContentEditable === true,
      });
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    element.addEventListener("wheel", onWheel, { passive: true });
    element.addEventListener("touchstart", onTouchStart, { passive: true });
    element.addEventListener("touchmove", onTouchMove, { passive: true });
    element.addEventListener("keydown", onKeyDown);
    return () => {
      element.removeEventListener("scroll", onScroll);
      element.removeEventListener("wheel", onWheel);
      element.removeEventListener("touchstart", onTouchStart);
      element.removeEventListener("touchmove", onTouchMove);
      element.removeEventListener("keydown", onKeyDown);
      // 卸载前把最后位置留给所属会话，keep-warm 切回来时能恢复。
      if (keyRef.current) {
        scrollMemory.set(keyRef.current, {
          top: element.scrollTop,
          stick: stickRef.current,
        });
      }
    };
  }, []);

  // 切会话：没有记忆时按贴底处理，绝不能沿用上一个会话的 stickRef
  // （否则在 A 里向上翻过，切到 B 会停在 B 的顶部）。
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    keyRef.current = memoryKey;
    intentRef.current = "none";
    const saved = memoryKey ? scrollMemory.get(memoryKey) : undefined;
    stickRef.current = saved ? saved.stick : initialFollowing();
    setFollowing(stickRef.current);
    if (saved && !saved.stick) {
      element.scrollTop = saved.top;
      lastObservedScrollTopRef.current = element.scrollTop;
    } else {
      element.scrollTop = element.scrollHeight;
      lastObservedScrollTopRef.current = element.scrollTop;
    }
  }, [memoryKey]);

  useEffect(() => {
    const element = ref.current;
    if (!element || !stickRef.current) return;
    // commit 贴底前对账（ZCode reconcileFollowingForContentAnchor）：同帧的
    // wheel/触摸意图或未观察的上滚立即解除跟随，绝不把用户拽回底部。
    const nextFollowing = reconcileFollowingForContentAnchor({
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
    if (!nextFollowing) {
      stickRef.current = false;
      setFollowing(false);
      return;
    }
    element.scrollTop = element.scrollHeight;
    lastObservedScrollTopRef.current = element.scrollTop;
  }, [dependency]);

  /**
   * 主动解除贴底（轮导航跳转到历史 query 时）。
   *
   * 只赋值 scrollTop 不够：流式正文下一次 commit 会按 still-true 的 stickRef
   * 把视口拽回底部，跳转等于没发生。ZCode 的 `scrollToQuery` 同样先
   * `commitFollowing(false)` 再滚动。
   */
  const releaseFollowing = () => {
    const element = ref.current;
    intentRef.current = "none";
    stickRef.current = false;
    setFollowing(false);
    if (element && keyRef.current) {
      scrollMemory.set(keyRef.current, {
        top: element.scrollTop,
        stick: false,
      });
    }
  };

  // 贴底必须 instant（scrollTop 赋值）：smooth 的中间帧会被 scroll 判定误读为「离底」。
  const scrollToBottom = () => {
    const element = ref.current;
    if (!element) return;
    intentRef.current = "none";
    stickRef.current = true;
    setFollowing(true);
    element.scrollTop = element.scrollHeight;
    lastObservedScrollTopRef.current = element.scrollTop;
    if (keyRef.current) {
      scrollMemory.set(keyRef.current, { top: element.scrollTop, stick: true });
    }
  };

  return { ref, following, scrollToBottom, releaseFollowing };
}
