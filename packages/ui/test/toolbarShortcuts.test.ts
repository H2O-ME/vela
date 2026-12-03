import assert from "node:assert/strict";
import { test } from "node:test";
import {
  getChatToolbarShortcutKey,
  getNextConfigSelectValue,
} from "../src/lib/toolbarShortcuts.js";

/**
 * composer 工具栏快捷键（照 ZCode `shortcutCommands.ts` 的
 * `openModelMenu` / `cycleSessionMode` / `cycleThoughtLevel`）：
 * 三个都是**显式 Ctrl**（mac 上也是 Ctrl，Cmd+M 会被系统最小化截获）。
 */
test("Ctrl+M 模型、Ctrl+Shift+M 模式、Ctrl+T 档位（显式 Ctrl）", () => {
  const key = (over: Partial<Parameters<typeof getChatToolbarShortcutKey>[0]>) =>
    getChatToolbarShortcutKey({
      key: "m",
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
      ...over,
    });

  assert.equal(key({}), "model");
  assert.equal(key({ shiftKey: true }), "mode");
  assert.equal(key({ key: "T" }), "thought");
  assert.equal(key({ key: "T", shiftKey: true }), null);
  assert.equal(key({ key: "m", ctrlKey: false, metaKey: false }), null);
  // Cmd 变体不再匹配（ZCode 明确只用 Ctrl）。
  assert.equal(key({ metaKey: true, ctrlKey: false }), null);
  // 修饰键必须精确：Cmd+Ctrl 同按、AltGr、长按 repeat、IME 合成都不触发。
  assert.equal(key({ metaKey: true }), null);
  assert.equal(key({ altKey: true }), null);
  assert.equal(key({ repeat: true }), null);
  assert.equal(key({ isComposing: true }), null);
});

test("循环取值到末尾回绕，空表/缺席安全", () => {
  const values = ["low", "high", "max"];
  assert.equal(getNextConfigSelectValue(values, "low"), "high");
  assert.equal(getNextConfigSelectValue(values, "max"), "low");
  assert.equal(getNextConfigSelectValue(values, undefined), "low");
  assert.equal(getNextConfigSelectValue(values, "unknown"), "low");
  assert.equal(getNextConfigSelectValue([], "low"), undefined);
});
