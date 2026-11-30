import assert from "node:assert/strict";
import { test } from "node:test";
import {
  anchorActionAfterContentChange,
  BOTTOM_ANCHOR_EPSILON_PX,
  historyPrefetchTriggerPx,
  initialFollowing,
  LOAD_OLDER_TRIGGER_PX,
  reconcileFollowingForContentAnchor,
  shouldShowBackToBottom,
  shouldTriggerLoadOlder,
  timelineKeyboardScrollIntent,
  timelineTouchScrollIntent,
  timelineWheelScrollIntent,
} from "../src/lib/timelineScrollAnchor.js";
import { shouldFocusTimelineAfterSend } from "../src/lib/promptScrollFocusPolicy.js";

/**
 * 时间线滚动锚点（照 ZCode `v4/timelineScrollAnchor.ts`）。
 *
 * 这些是纯函数，覆盖的是"用户阅读权"的判定边界：上滚立刻解除跟随、
 * 内容 commit 时用意图对账、贴底阈值、补拉预取。
 */

const BOTTOM = { scrollTop: 900, scrollHeight: 1000, clientHeight: 100 };

test("滚动意图：wheel 负值向上，touch 手指下移向上，输入控件内按键忽略", () => {
  assert.equal(timelineWheelScrollIntent(-10), "awayFromBottom");
  assert.equal(timelineWheelScrollIntent(10), "towardBottom");
  assert.equal(timelineWheelScrollIntent(0), "none");

  assert.equal(timelineTouchScrollIntent(100, 140), "awayFromBottom");
  assert.equal(timelineTouchScrollIntent(140, 100), "towardBottom");

  assert.equal(
    timelineKeyboardScrollIntent({
      key: "ArrowUp",
      shiftKey: false,
      editableTarget: false,
    }),
    "awayFromBottom",
  );
  assert.equal(
    timelineKeyboardScrollIntent({
      key: "ArrowUp",
      shiftKey: false,
      editableTarget: true,
    }),
    "none",
  );
});

test("内容 commit 对账：明确上滚解除跟随，无意图保持原值", () => {
  assert.equal(
    reconcileFollowingForContentAnchor({
      following: true,
      metrics: BOTTOM,
      lastObservedScrollTop: 900,
      userScrollIntent: "awayFromBottom",
    }),
    false,
  );
  assert.equal(
    reconcileFollowingForContentAnchor({
      following: true,
      metrics: { scrollTop: 200, scrollHeight: 1000, clientHeight: 100 },
      lastObservedScrollTop: 900,
      userScrollIntent: "unknown",
    }),
    false,
    "未观察的上滚（scrollTop 明显回退）必须解除跟随",
  );
  assert.equal(
    reconcileFollowingForContentAnchor({
      following: true,
      metrics: BOTTOM,
      lastObservedScrollTop: 900,
      userScrollIntent: "towardBottom",
    }),
    true,
  );
  assert.equal(
    reconcileFollowingForContentAnchor({
      following: false,
      metrics: { scrollTop: 0, scrollHeight: 1000, clientHeight: 100 },
      lastObservedScrollTop: 0,
      userScrollIntent: "awayFromBottom",
    }),
    false,
  );
});

test("贴底阈值：距底 ≤ 48px 算在底部", () => {
  const at = (scrollTop: number) => ({
    scrollTop,
    scrollHeight: 1000,
    clientHeight: 100,
  });
  assert.equal(
    reconcileFollowingForContentAnchor({
      following: false,
      metrics: at(1000 - 100 - BOTTOM_ANCHOR_EPSILON_PX),
      lastObservedScrollTop: 0,
      userScrollIntent: "towardBottom",
    }),
    true,
  );
  assert.equal(
    reconcileFollowingForContentAnchor({
      following: false,
      metrics: at(1000 - 100 - BOTTOM_ANCHOR_EPSILON_PX - 1),
      lastObservedScrollTop: 0,
      userScrollIntent: "unknown",
    }),
    false,
  );
});

test("内容变化：仅跟随且宽度稳定时贴底", () => {
  assert.equal(anchorActionAfterContentChange(true), "stickToBottom");
  assert.equal(anchorActionAfterContentChange(false), "hold");
  assert.equal(anchorActionAfterContentChange(true, true), "hold");
});

test("回到底部按钮：解除跟随且存在内容才显示", () => {
  assert.equal(shouldShowBackToBottom(false, 3), true);
  assert.equal(shouldShowBackToBottom(false, 0), false);
  assert.equal(shouldShowBackToBottom(true, 3), false);
  assert.equal(initialFollowing(), true);
});

test("补拉预取：按两屏放大且不低于 64px；在途/无更早历史不触发", () => {
  assert.equal(historyPrefetchTriggerPx(800), 1600);
  assert.equal(historyPrefetchTriggerPx(10), LOAD_OLDER_TRIGGER_PX);
  assert.equal(historyPrefetchTriggerPx(Number.NaN), LOAD_OLDER_TRIGGER_PX);

  assert.equal(
    shouldTriggerLoadOlder({
      scrollTop: 100,
      canLoadOlder: true,
      loadingOlder: false,
      triggerPx: 200,
    }),
    true,
  );
  assert.equal(
    shouldTriggerLoadOlder({
      scrollTop: 100,
      canLoadOlder: true,
      loadingOlder: true,
      triggerPx: 200,
    }),
    false,
  );
  assert.equal(
    shouldTriggerLoadOlder({
      scrollTop: 300,
      canLoadOlder: true,
      loadingOlder: false,
      triggerPx: 200,
    }),
    false,
  );
});

test("发送后贴底：只有 startNow 抢阅读位置，入队不抢", () => {
  assert.equal(shouldFocusTimelineAfterSend({ routingMode: "startNow" }), true);
  assert.equal(shouldFocusTimelineAfterSend({ routingMode: "enqueue" }), false);
});
