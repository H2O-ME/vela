import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PermissionToolPreview } from "../src/components/PermissionToolPreview.js";
import {
  buildUnifiedDiff,
  countDiffLineStat,
  extractBeforeAfter,
} from "../src/lib/toolDiffPreview.js";

/**
 * unified diff 构造（权限审批卡的 Edit 预览与后续工具行复用）。
 * 断言覆盖 ZCode `lib/toolDiffPreview.ts` 对外可见的语义：
 * 文件头、新建/删除文件用 /dev/null、上下文窗口、增删计数。
 */

test("buildUnifiedDiff：给出 git 头与 unified 头，正文按行前缀标记", () => {
  const patch = buildUnifiedDiff("a\nb\nc", "a\nB\nc", "src/x.ts");
  const lines = patch.split("\n");
  assert.equal(lines[0], "diff --git a/src/x.ts b/src/x.ts");
  assert.equal(lines[1], "--- a/src/x.ts");
  assert.equal(lines[2], "+++ b/src/x.ts");
  assert.ok(lines[3]!.startsWith("@@ -1,3 +1,3 @@"));
  assert.ok(lines.includes("-b"));
  assert.ok(lines.includes("+B"));
  assert.ok(lines.includes(" a"));
});

test("buildUnifiedDiff：新建文件用 /dev/null 表示不存在的一侧", () => {
  const patch = buildUnifiedDiff("", "one\ntwo", "new.ts");
  assert.ok(patch.includes("--- /dev/null"));
  assert.ok(patch.includes("+++ b/new.ts"));
  assert.equal(countDiffLineStat(patch).added, 2);
});

test("buildUnifiedDiff：删除文件同样走 /dev/null", () => {
  const patch = buildUnifiedDiff("one\ntwo", "", "gone.ts");
  assert.ok(patch.includes("+++ /dev/null"));
  assert.equal(countDiffLineStat(patch).removed, 2);
});

test("审批卡将 Edit 清空文件显示为保留文件并删除其内容", () => {
  const html = renderToStaticMarkup(createElement(PermissionToolPreview, {
    toolName: "Edit",
    input: { file_path: "notes.md", old_string: "最后一行", new_string: "",
      previousContent: "最后一行", proposedContent: "", replacements: 1 },
  }));
  assert.ok(html.includes("+++ b/notes.md"));
  assert.ok(html.includes("-最后一行"));
  assert.ok(!html.includes("/dev/null"));
});

test("buildUnifiedDiff：contextLines 只保留变更附近的行窗口", () => {
  const before = Array.from({ length: 60 }, (_, index) => `line-${index}`).join(
    "\n",
  );
  const after = before.replace("line-30", "line-30-changed");
  const patch = buildUnifiedDiff(before, after, "big.ts", { contextLines: 2 });
  const contextLines = patch
    .split("\n")
    .filter(
      (line) =>
        line.startsWith(" ") ||
        line.startsWith("+line") ||
        line.startsWith("-line"),
    );
  // 变更行本身（1 删 1 增）+ 上下各 2 行上下文 → 6 行正文（60 行全文不应出现）。
  assert.equal(
    contextLines.length,
    6,
    `窗口应裁到 6 行，实际 ${contextLines.length} 行`,
  );
  assert.ok(patch.includes("-line-30"));
  assert.ok(patch.includes("+line-30-changed"));
});

test("countDiffLineStat：文件头不计入增删", () => {
  const stat = countDiffLineStat(
    [
      "diff --git a/x b/x",
      "--- a/x",
      "+++ b/x",
      "@@ -1,1 +1,2 @@",
      " keep",
      "+add",
      "-gone",
    ].join("\n"),
  );
  // "--- a/x" 的正文语义是头，不统计；"-gone" 才是删除。
  assert.deepEqual(stat, { added: 1, removed: 1 });
});

test("extractBeforeAfter：按 ZCode 键集合取回 before/after", () => {
  assert.deepEqual(extractBeforeAfter({ old_string: "a", new_string: "b" }), {
    before: "a",
    after: "b",
  });
  assert.deepEqual(extractBeforeAfter({ oldText: "a", newText: "b" }), {
    before: "a",
    after: "b",
  });
  assert.equal(extractBeforeAfter({ file_path: "x" }), null);
  assert.equal(extractBeforeAfter(null), null);
});

test("buildUnifiedDiff：大区间不退化成一整块删加（有唯一行锚点时可拆分）", () => {
  // 200 行 × 200 行 = 40000 单元格，仍走 LCS；这里用 300×300=90000 触发大区间分支。
  const before = Array.from({ length: 300 }, (_, index) => `row-${index}`);
  const after = [...before];
  after[150] = "row-150-changed";
  const patch = buildUnifiedDiff(
    before.join("\n"),
    after.join("\n"),
    "huge.ts",
  );
  // 未改动的相邻行必须以上下文行（空格前缀）出现，而不是被整段重写。
  assert.ok(patch.includes(" row-149"));
  assert.ok(patch.includes(" row-151"));
  assert.equal(countDiffLineStat(patch).added, 1);
  assert.equal(countDiffLineStat(patch).removed, 1);
});
