import assert from "node:assert/strict";
import { test } from "node:test";
import {
  getChatToolbarShortcutKey,
  getNextConfigSelectValue,
} from "../src/lib/toolbarShortcuts.js";

/**
 * composer 工具栏快捷键（照 ZCode `v4/composer/toolbarShortcuts.ts`）：
 * Ctrl/Cmd+M 模型、Ctrl/Cmd+Shift+M 模式、Ctrl/Cmd+T 思考档位。
 */
test('Ctrl/Cmd+M 模型、Ctrl/Cmd+Shift+M 模式、Ctrl/Cmd+T 档位', () => {
  const key = (over: Partial<Parameters<typeof getChatToolbarShortcutKey>[0]>) =>
    getChatToolbarShortcutKey({
      key: "m",
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
      ...over,
    });

  assert.equal(key({}), "model");
  assert.equal(key({ metaKey: true, ctrlKey: false }), "model");
  assert.equal(key({ shiftKey: true }), "mode");
  assert.equal(key({ key: "T" }), "thought");
  assert.equal(key({ key: "T", shiftKey: true }), null);
  assert.equal(key({ key: "m", ctrlKey: false, metaKey: false }), null);
});

test("循环取值到末尾回绕，空表/缺席安全", () => {
  const values = ["low", "high", "max"];
  assert.equal(getNextConfigSelectValue(values, "low"), "high");
  assert.equal(getNextConfigSelectValue(values, "max"), "low");
  assert.equal(getNextConfigSelectValue(values, undefined), "low");
  assert.equal(getNextConfigSelectValue(values, "unknown"), "low");
  assert.equal(getNextConfigSelectValue([], "low"), undefined);
});
