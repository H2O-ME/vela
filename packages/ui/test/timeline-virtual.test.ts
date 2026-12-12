import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  TimelineRowHeightCache,
  DEFAULT_ROW_HEIGHT_ESTIMATE_PX,
} from "../src/lib/timelineRowHeightCache.js";
import {
  getConversationRowsPartition,
  splitConversationTimelineLiveTail,
} from "../src/lib/conversationRowsPartition.js";
import {
  prependScrollAdjustment,
  prependVirtualAnchorAdjustment,
  shouldAdjustVirtualizerForItemSizeChange,
} from "../src/lib/timelineScrollAnchor.js";
import {
  buildChatSessionScrollMemoryKey,
  canReleasePendingScrollRestore,
  clearChatSessionScrollMemoryForTest,
  readChatSessionScrollMemoryState,
  resolveChatSessionScrollRestoreTop,
  saveChatSessionScrollMemoryState,
} from "../src/lib/chatSessionScrollMemory.js";
import type { TurnGroup } from "../src/lib/turnGroups.js";

/**
 * 虚拟滚动纯函数层（照 ZCode 同名模块）：
 * - 高度缓存：写入刷新淘汰序、非法高度忽略、超限淘汰最旧；
 * - 分区：引用稳定、最后一轮为 tail、同 key 前移收敛；
 * - live tail：最后一轮脱离虚拟列表；
 * - 前插补偿：真前插才平移，测高补偿在跟随/过渡时抑制；
 * - 滚动记忆：键构建、LRU 上限、恢复钳制。
 */

function turn(key: string): TurnGroup {
  return { key, rows: [] };
}

describe("TimelineRowHeightCache", () => {
  it("estimate falls back and records real measurements", () => {
    const cache = new TimelineRowHeightCache(2);
    assert.equal(cache.estimate("a"), DEFAULT_ROW_HEIGHT_ESTIMATE_PX);
    cache.set("a", 120);
    assert.equal(cache.estimate("a"), 120);
    assert.equal(cache.get("a"), 120);
  });

  it("ignores non-finite measurements and evicts oldest beyond cap", () => {
    const cache = new TimelineRowHeightCache(2);
    cache.set("a", Number.NaN);
    cache.set("b", -5);
    assert.equal(cache.size, 0);
    cache.set("a", 10);
    cache.set("b", 20);
    cache.set("a", 11); // refresh order: b becomes oldest
    cache.set("c", 30);
    assert.equal(cache.get("b"), undefined);
    assert.equal(cache.get("a"), 11);
    assert.equal(cache.get("c"), 30);
  });

  it("clear resets (session switch)", () => {
    const cache = new TimelineRowHeightCache();
    cache.set("x", 99);
    cache.clear();
    assert.equal(cache.size, 0);
    assert.equal(cache.estimate("x"), DEFAULT_ROW_HEIGHT_ESTIMATE_PX);
  });
});

describe("conversation rows partition", () => {
  it("last turn is tail, partition is reference-stable", () => {
    const turns = [turn("turn:a"), turn("turn:b"), turn("turn:c")];
    const first = getConversationRowsPartition(turns);
    assert.deepEqual(
      first.history.map((t) => t.key),
      ["turn:a", "turn:b"],
    );
    assert.deepEqual(
      first.tail.map((t) => t.key),
      ["turn:c"],
    );
    assert.equal(getConversationRowsPartition(turns), first);
  });

  it("empty input gives empty partition", () => {
    const partition = getConversationRowsPartition([]);
    assert.deepEqual(partition, { history: [], tail: [] });
  });

  it("live tail holds last turn out of virtualized units", () => {
    const turns = [turn("turn:a"), turn("turn:b"), turn("turn:c")];
    const split = splitConversationTimelineLiveTail(
      getConversationRowsPartition(turns),
      turns,
    );
    assert.equal(split.liveUnit?.key, "turn:c");
    assert.deepEqual(
      split.virtualizedUnits.map((t) => t.key),
      ["turn:a", "turn:b"],
    );
    assert.equal(split.liveUnitIndex, 2);
  });
});

describe("prepend compensation", () => {
  it("only true prepend (first row id shrinks) shifts", () => {
    assert.equal(
      prependScrollAdjustment({
        prevFirstRowId: 100,
        nextFirstRowId: 50,
        prevTotalSize: 1000,
        nextTotalSize: 1400,
      }),
      400,
    );
    assert.equal(
      prependScrollAdjustment({
        prevFirstRowId: 50,
        nextFirstRowId: 100,
        prevTotalSize: 1000,
        nextTotalSize: 1400,
      }),
      null,
    );
    assert.equal(
      prependScrollAdjustment({
        prevFirstRowId: null,
        nextFirstRowId: 50,
        prevTotalSize: 0,
        nextTotalSize: 1400,
      }),
      null,
    );
  });

  it("virtual anchor adjustment targets absolute position", () => {
    assert.equal(
      prependVirtualAnchorAdjustment(
        { key: "turn:a", offsetTop: 200, start: 0 },
        { key: "turn:a", offsetTop: 200, start: 600 },
        300,
      ),
      100,
    );
    assert.equal(
      prependVirtualAnchorAdjustment(
        { key: "turn:a", offsetTop: 200, start: 0 },
        { key: "turn:b", offsetTop: 200, start: 600 },
        300,
      ),
      null,
    );
  });

  it("size-change adjustment suppressed while following or resizing", () => {
    const base = {
      suppressAdjustment: false,
      contentWidthChanging: false,
      itemEnd: 100,
      scrollTop: 500,
    };
    assert.equal(
      shouldAdjustVirtualizerForItemSizeChange({ ...base, following: false }),
      true,
    );
    assert.equal(
      shouldAdjustVirtualizerForItemSizeChange({ ...base, following: true }),
      false,
    );
    assert.equal(
      shouldAdjustVirtualizerForItemSizeChange({
        ...base,
        following: false,
        contentWidthChanging: true,
      }),
      false,
    );
    assert.equal(
      shouldAdjustVirtualizerForItemSizeChange({
        ...base,
        following: false,
        itemEnd: 900,
      }),
      false,
    );
  });
});

describe("chat session scroll memory", () => {
  it("builds workspace+session keys and clamps restore top", () => {
    clearChatSessionScrollMemoryForTest();
    const key = buildChatSessionScrollMemoryKey({
      workspacePath: "/work/app",
      sessionId: "ses_1",
    });
    assert.equal(key, "/work/app::session:ses_1");
    saveChatSessionScrollMemoryState(key, {
      scrollTop: 9999,
      scrollHeight: 2000,
      clientHeight: 800,
      updatedAt: 1,
    });
    const state = readChatSessionScrollMemoryState(key);
    assert.ok(state);
    assert.equal(
      resolveChatSessionScrollRestoreTop(state, {
        clientHeight: 800,
        scrollHeight: 2000,
      }),
      1200,
    );
    assert.equal(buildChatSessionScrollMemoryKey({ workspacePath: " ", sessionId: "s" }), null);
  });

  it("pending restore releases only when target is reachable (detached restore)", () => {
    const saved = { scrollTop: 1500, scrollHeight: 3000 };
    // 内容未到齐（只有首批行）：最大可滚 200 < 目标 1500 → 不释放，意图挂起。
    assert.equal(
      canReleasePendingScrollRestore(saved, { clientHeight: 800, scrollHeight: 1000 }),
      false,
    );
    // 内容到齐：最大可滚 2200 >= 目标 → 释放。
    assert.equal(
      canReleasePendingScrollRestore(saved, { clientHeight: 800, scrollHeight: 3000 }),
      true,
    );
    // 内容已达保存时高度（即使目标位置仍够不着，位置按 clamp 落地可接受）。
    assert.equal(
      canReleasePendingScrollRestore(saved, { clientHeight: 800, scrollHeight: 3100 }),
      true,
    );
  });
});
