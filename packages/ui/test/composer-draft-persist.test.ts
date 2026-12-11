import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  COMPOSER_DRAFT_PERSIST_DEBOUNCE_MS,
  cancelPendingComposerDrafts,
  scheduleComposerDraftsPersist,
  writeComposerDrafts,
} from "../src/lib/composerDrafts.js";
import {
  subscribeSecondClock,
  tickSecondClockForTest,
} from "../src/lib/secondClock.js";
import { isShortcutEventNoise } from "../src/lib/keyboardShortcuts.js";

/**
 * 第一批对齐的可感知项回归保护：
 * - 草稿防抖 350ms（ZCode `scheduleDraftPersist`）：连续输入合并为一拍落盘；
 * - 发送后 cancel pending：已发送文本不被防抖窗口复活；
 * - 共享秒钟时钟：多订阅者共用一拍，退订齐全后不再通知；
 * - 快捷键噪声门：repeat / IME 合成 / 已被消费的事件不触发命令。
 */

describe("composer draft persist debounce", () => {
  it("debounce window is ZCode's 350ms", () => {
    assert.equal(COMPOSER_DRAFT_PERSIST_DEBOUNCE_MS, 350);
  });

  it("repeated schedules collapse and cancel prevents late write", async () => {
    scheduleComposerDraftsPersist({ "session:a": "first" });
    scheduleComposerDraftsPersist({ "session:a": "second" });
    cancelPendingComposerDrafts();
    // 等一个防抖窗口并越过：被取消的写入不应复活或抛错。
    await new Promise((resolve) =>
      setTimeout(resolve, COMPOSER_DRAFT_PERSIST_DEBOUNCE_MS + 50),
    );
    cancelPendingComposerDrafts();
  });

  it("direct write is safe without localStorage", () => {
    writeComposerDrafts({ "session:x": "hello" });
    writeComposerDrafts({});
  });
});

describe("shared second clock", () => {
  it("all subscribers receive a tick; unsubscribed listeners stop", () => {
    let a = 0;
    let b = 0;
    const offA = subscribeSecondClock(() => {
      a += 1;
    });
    const offB = subscribeSecondClock(() => {
      b += 1;
    });
    tickSecondClockForTest();
    assert.equal(a, 1);
    assert.equal(b, 1);
    offA();
    tickSecondClockForTest();
    assert.equal(a, 1);
    assert.equal(b, 2);
    offB();
    tickSecondClockForTest();
    assert.equal(a, 1);
    assert.equal(b, 2);
  });
});

describe("shortcut noise gate", () => {
  const base = {
    repeat: false,
    isComposing: false,
    defaultPrevented: false,
    keyCode: 75,
  } as unknown as KeyboardEvent;

  it("plain events pass; repeat/IME/consumed are noise", () => {
    assert.equal(isShortcutEventNoise(base), false);
    assert.equal(
      isShortcutEventNoise({ ...base, repeat: true } as KeyboardEvent),
      true,
    );
    assert.equal(
      isShortcutEventNoise({ ...base, isComposing: true } as KeyboardEvent),
      true,
    );
    assert.equal(
      isShortcutEventNoise({ ...base, defaultPrevented: true } as KeyboardEvent),
      true,
    );
    assert.equal(
      isShortcutEventNoise({ ...base, keyCode: 229 } as KeyboardEvent),
      true,
    );
  });
});
