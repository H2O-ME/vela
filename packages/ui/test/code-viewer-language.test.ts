import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CODE_HIGHLIGHT_MAX_CHARS,
  inferPreviewLanguage,
  isMermaidLanguage,
  looksLikeDiff,
} from "../src/lib/codeViewerLanguage.js";

/**
 * 只读预览的语言推断（照 ZCode inferCodeLanguage 的顺序与兜底）：
 * 扩展名表 → shebang → diff 形状 → `log`。
 */

test("inferPreviewLanguage：扩展名表命中（含 cc/h/svg 等次级映射）", () => {
  assert.equal(inferPreviewLanguage("src/main.ts"), "typescript");
  assert.equal(inferPreviewLanguage("src/main.tsx"), "tsx");
  assert.equal(inferPreviewLanguage("lib/a.cc"), "cpp");
  assert.equal(inferPreviewLanguage("include/a.h"), "c");
  assert.equal(inferPreviewLanguage("assets/icon.svg"), "xml");
  assert.equal(inferPreviewLanguage("notes.txt"), "log");
  // Windows 分隔符与绝对路径也按叶子取扩展名
  assert.equal(inferPreviewLanguage("C:\\repo\\app\\main.py"), "python");
});

test("inferPreviewLanguage：shebang 判定 python / bash", () => {
  assert.equal(
    inferPreviewLanguage("script", "#!/usr/bin/env python3\n..."),
    "python",
  );
  assert.equal(inferPreviewLanguage("run", "#!/bin/bash\nset -e"), "bash");
  assert.equal(inferPreviewLanguage("run", "#!/bin/sh\nset -e"), "bash");
  assert.equal(inferPreviewLanguage("tool", "#!/usr/bin/node"), "log");
});

test("inferPreviewLanguage：diff 形状与 log 兜底", () => {
  assert.equal(
    inferPreviewLanguage("output", "@@ -1,2 +1,3 @@\n-a\n+b"),
    "diff",
  );
  assert.equal(inferPreviewLanguage("output", "diff --git a/x b/x"), "diff");
  assert.equal(inferPreviewLanguage("no-extension", "plain text"), "log");
});

test("looksLikeDiff / isMermaidLanguage / 高亮上限", () => {
  assert.equal(looksLikeDiff("--- a/x\n+++ b/x"), true);
  assert.equal(looksLikeDiff("just text"), false);
  assert.equal(isMermaidLanguage("mermaid"), true);
  assert.equal(isMermaidLanguage("typescript"), false);
  assert.equal(CODE_HIGHLIGHT_MAX_CHARS, 64 * 1024);
});
