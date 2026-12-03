import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AgentTool, ToolContext } from "../src/tool.js";
import { builtinTools } from "../src/tools/files.js";
import { bashTool } from "../src/tools/bash.js";

/**
 * 内置工具的契约测试。
 *
 * 存在的理由：工具名与输入字段是**模型可见契约**。改名或改字段不会让
 * typecheck 失败，只会让模型调用成功率悄悄下降 —— 上一版把工具写成
 * 小写 `read`/`glob`、给 Glob/Grep 发明了 `max_results`/`include`，
 * 类型检查全程通过。这里逐条钉住与 ZCode 对齐的字段与输出格式。
 */

const dir = mkdtempSync(join(tmpdir(), "vela-tools-"));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));

function workspace(name: string): string {
  const root = join(dir, name);
  mkdirSync(root, { recursive: true });
  return root;
}

function context(rootPath: string): ToolContext {
  return {
    rootPath,
    sessionId: "ses_tools",
    signal: new AbortController().signal,
    reportProgress: () => undefined,
    readFileState: new Map(),
  };
}

function tool(name: string): AgentTool {
  const found = [...builtinTools, bashTool].find((entry) => entry.name === name);
  assert.ok(found, "missing tool: " + name);
  return found;
}

function seed(root: string): void {
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, "docs"), { recursive: true });
  writeFileSync(join(root, "src", "a.ts"), ["const alpha = 1;", "const beta = 2;", "const gamma = 3;"].join("\n"));
  writeFileSync(join(root, "src", "b.ts"), ["export const Alpha = 4;"].join("\n"));
  writeFileSync(join(root, "docs", "guide.md"), ["# Guide", "alpha alpha"].join("\n"));
}

// ---------------------------------------------------------------------------
// 命名：与 ZCode 完全一致
// ---------------------------------------------------------------------------

test("builtin tool names match ZCode exactly", () => {
  assert.deepEqual(
    [...builtinTools, bashTool].map((entry) => entry.name),
    ["Read", "Write", "Edit", "Glob", "Grep", "Bash"],
  );
});

// ---------------------------------------------------------------------------
// Read：offset 是行号（1 起），输出 `行号\t内容`
// ---------------------------------------------------------------------------

test("Read treats offset as a 1-based line number and numbers output with tabs", async () => {
  const root = workspace("read");
  seed(root);

  const all = await tool("Read").invoke({ file_path: "src/a.ts" }, context(root));
  assert.equal(all.isError, undefined);
  assert.equal(all.text, "1\tconst alpha = 1;\n2\tconst beta = 2;\n3\tconst gamma = 3;");

  // offset=2 从第 2 行开始；若按 0 起解释会多带一行，行号也会错位。
  const page = await tool("Read").invoke({ file_path: "src/a.ts", offset: 2, limit: 2 }, context(root));
  assert.equal(page.text, "2\tconst beta = 2;\n3\tconst gamma = 3;");
});

test("Read emits a pagination hint that can be fed back as offset", async () => {
  const root = workspace("read-banner");
  seed(root);

  const result = await tool("Read").invoke({ file_path: "src/a.ts", limit: 2 }, context(root));
  assert.match(result.text, /\[Truncated: PARTIAL view — src[\\/]a\.ts: showing lines 1-2 of 3 total\./);
  // 下一页的 offset 必须是 3（最后一条已展示行 + 1），与 1 起语义自洽。
  assert.match(result.text, /Call Read with offset=3 limit=2 for the next page\./);
});

// ---------------------------------------------------------------------------
// Glob：pattern + path
// ---------------------------------------------------------------------------

test("Glob scopes the search with path and returns workspace-relative paths", async () => {
  const root = workspace("glob");
  seed(root);

  const scoped = await tool("Glob").invoke({ pattern: "**/*.ts", path: "src" }, context(root));
  assert.deepEqual(scoped.text.split("\n").sort(), ["src/a.ts", "src/b.ts"]);

  const all = await tool("Glob").invoke({ pattern: "**/*" }, context(root));
  assert.deepEqual(all.text.split("\n").sort(), ["docs/guide.md", "src/a.ts", "src/b.ts"]);
});

// ---------------------------------------------------------------------------
// Grep：output_mode 三态 + glob / -n / -i / head_limit
// ---------------------------------------------------------------------------

test("Grep defaults to files_with_matches", async () => {
  const root = workspace("grep-default");
  seed(root);

  const result = await tool("Grep").invoke({ pattern: "alpha" }, context(root));
  assert.deepEqual(result.text.split("\n").sort(), ["docs/guide.md", "src/a.ts"]);
});

test("Grep content mode shows line numbers and supports glob filtering", async () => {
  const root = workspace("grep-content");
  seed(root);

  const result = await tool("Grep").invoke(
    { pattern: "const", output_mode: "content", glob: "**/*.ts" },
    context(root),
  );
  assert.deepEqual(result.text.split("\n").sort(), [
    "src/a.ts:1: const alpha = 1;",
    "src/a.ts:2: const beta = 2;",
    "src/a.ts:3: const gamma = 3;",
    "src/b.ts:1: export const Alpha = 4;",
  ]);
});

test("Grep case-insensitive and count modes behave like rg flags", async () => {
  const root = workspace("grep-flags");
  seed(root);

  const insensitive = await tool("Grep").invoke(
    { pattern: "alpha", "-i": true, output_mode: "count" },
    context(root),
  );
  assert.deepEqual(insensitive.text.split("\n").sort(), ["docs/guide.md:1", "src/a.ts:1", "src/b.ts:1"]);

  const limited = await tool("Grep").invoke(
    { pattern: "const", output_mode: "content", head_limit: 1 },
    context(root),
  );
  assert.equal(limited.text.split("\n").length, 1);
});

test("Grep reports a missing path instead of pretending there were no matches", async () => {
  const root = workspace("grep-missing");
  seed(root);

  const result = await tool("Grep").invoke({ pattern: "x", path: "nope" }, context(root));
  assert.equal(result.isError, true);
  assert.match(result.text, /Path does not exist/);
});

// ---------------------------------------------------------------------------
// 写保护：Read-before-Write/Edit + 过期检测（对齐 ZCode read-file-state）
// ---------------------------------------------------------------------------

test("Write refuses to overwrite a file that was never read", async () => {
  const root = workspace("write-guard");
  seed(root);

  const result = await tool("Write").invoke(
    { file_path: "docs/guide.md", content: "overwritten" },
    context(root),
  );
  assert.equal(result.isError, true);
  assert.match(result.text, /File has not been read yet/);
});

test("Read authorizes Edit; an external change invalidates it", async () => {
  const root = workspace("edit-guard");
  seed(root);
  const ctx = context(root);
  const filePath = join(root, "src", "a.ts");

  // 部分读取不足以支撑整文件替换。
  await tool("Read").invoke({ file_path: "src/a.ts", limit: 1 }, ctx);
  const partial = await tool("Edit").invoke(
    { file_path: "src/a.ts", old_string: "alpha", new_string: "ALPHA" },
    ctx,
  );
  assert.equal(partial.isError, true);
  assert.match(partial.text, /File has not been read yet/);

  // 完整读取后可以编辑。
  await tool("Read").invoke({ file_path: "src/a.ts" }, ctx);
  const edited = await tool("Edit").invoke(
    { file_path: "src/a.ts", old_string: "alpha", new_string: "ALPHA" },
    ctx,
  );
  assert.equal(edited.isError, undefined);

  // 外部改动（模拟 linter/用户）会让已读状态过期。
  writeFileSync(filePath, "// changed outside\nconst alpha = 1;\nconst beta = 2;\nconst gamma = 3;");
  const future = new Date(Date.now() + 5_000);
  utimesSync(filePath, future, future);
  const stale = await tool("Edit").invoke(
    { file_path: "src/a.ts", old_string: "beta", new_string: "BETA" },
    ctx,
  );
  assert.equal(stale.isError, true);
  assert.match(stale.text, /File has been modified since read/);

  // 重新读取后恢复可用。
  await tool("Read").invoke({ file_path: "src/a.ts" }, ctx);
  const recovered = await tool("Write").invoke(
    { file_path: "src/a.ts", content: "const clean = true;\n" },
    ctx,
  );
  assert.equal(recovered.isError, undefined);
});

test("Read 缺失文件给 cwd 提示与相近文件名建议（ZCode findSimilarFilename）", async () => {
  // 修复依据：ZCode createMissingReadFileMessage。路径拼错时裸 ENOENT 会让
  // 模型浪费一两轮猜路径；先同 stem 命中，再 Levenshtein ≤ 3。
  const root = workspace("read-missing");
  seed(root);
  const ctx = context(root);
  const result = await tool("Read").invoke(
    { file_path: "src/a.tsx" },
    ctx,
  );
  assert.equal(result.isError, true);
  assert.match(result.text, /File does not exist/);
  assert.match(result.text, /current working directory/);
  assert.match(result.text, /Did you mean a\.ts\?/);
});

test("Edit old_string === new_string 短路，不写文件也不记变更", async () => {
  // 修复依据：ZCode edit.ts 的 EditErrorCode.NO_CHANGE。无变更时若照常写入，
  // mtime 会前进、checkpoint 会记一条幽灵改动，撤销后又"还原"成相同内容。
  const root = workspace("edit-no-change");
  seed(root);
  const ctx = context(root);
  const filePath = join(root, "src", "a.ts");
  const before = readFileSync(filePath, "utf8");
  const changes: unknown[] = [];
  const trackingCtx: ToolContext = {
    ...ctx,
    recordFileChange: (change) => changes.push(change),
  };
  await tool("Read").invoke({ file_path: "src/a.ts" }, trackingCtx);

  const result = await tool("Edit").invoke(
    { file_path: "src/a.ts", old_string: "alpha", new_string: "alpha" },
    trackingCtx,
  );
  assert.equal(result.isError, true);
  assert.match(result.text, /No changes to make/);
  assert.equal(readFileSync(filePath, "utf8"), before);
  assert.equal(changes.length, 0);
});

test("Edit 在 CRLF 文件上按 LF 匹配并保留原换行风格", async () => {
  // 修复依据：ZCode `edit-matchers.ts` 的 normalizeLineEndings + edit.ts 的
  // detectLineEndings。旧实现直接拿原文精确匹配，Windows 上 CRLF 文件里
  // 模型传 `\n` 组成的 old_string 永远 occurrences === 0，报的是误导性的
  // "not found"；old="a\nb" / new="a\r\nb" 这类只改换行的入参还会被误判成
  // 有变更。这里同时钉住"能匹配"与"写回仍是 CRLF"。
  const root = workspace("edit-crlf");
  seed(root);
  const ctx = context(root);
  const filePath = join(root, "src", "crlf.ts");
  writeFileSync(filePath, "line one\r\nline two\r\nline three\r\n", "utf8");
  await tool("Read").invoke({ file_path: "src/crlf.ts" }, ctx);

  // 只改换行的入参在归一后等价 → NO_CHANGE，不写文件。
  const noChange = await tool("Edit").invoke(
    {
      file_path: "src/crlf.ts",
      old_string: "line one\nline two",
      new_string: "line one\r\nline two",
    },
    ctx,
  );
  assert.equal(noChange.isError, true);
  assert.match(noChange.text, /No changes to make/);
  assert.equal(
    readFileSync(filePath, "utf8"),
    "line one\r\nline two\r\nline three\r\n",
  );

  // 用 `\n` 组成的 old_string 能命中 CRLF 文件，写回仍是 CRLF。
  const result = await tool("Edit").invoke(
    {
      file_path: "src/crlf.ts",
      old_string: "line two\nline three",
      new_string: "line two changed\nline three",
    },
    ctx,
  );
  assert.equal(result.isError, undefined);
  const written = readFileSync(filePath, "utf8");
  assert.equal(written, "line one\r\nline two changed\r\nline three\r\n");
  // 写回没有混入裸 LF。
  assert.equal(/(?<!\r)\n/.test(written), false);
});

test("Edit 在 LF 文件上不引入 CRLF", async () => {
  const root = workspace("edit-lf");
  seed(root);
  const ctx = context(root);
  const filePath = join(root, "src", "a.ts");
  await tool("Read").invoke({ file_path: "src/a.ts" }, ctx);

  const result = await tool("Edit").invoke(
    { file_path: "src/a.ts", old_string: "alpha", new_string: "alpha\nbeta" },
    ctx,
  );
  assert.equal(result.isError, undefined);
  const written = readFileSync(filePath, "utf8");
  assert.equal(written.includes("\r\n"), false);
  assert.match(written, /alpha\nbeta/);
});

// ---------------------------------------------------------------------------
// 路径策略：对齐 ZCode `resolveWorkspacePath`，工作区外绝对路径不被夹取。
//
// 修复依据：旧版无条件 clamp 让 yolo「完全访问」档也读不到工作区外文件，
// 模型于是把失败归因为"Read 工具限制在工作区内"。权限档位与路径解析是两套
// 独立机制——Read 本就 needsApproval=false，不受档位控制，故这里必须放开。
// ---------------------------------------------------------------------------

test("Read accepts an absolute path outside the workspace root (ZCode path-policy)", async () => {
  const root = workspace("path-outside");
  // 外部文件放在 root 的兄弟位置：相对 root 需要 `..`，旧版会抛越界错误。
  const outside = join(root, "..", "path-outside-external.txt");
  writeFileSync(outside, "external content\nline two\n");

  const result = await tool("Read").invoke({ file_path: outside }, context(root));
  assert.equal(result.isError, undefined);
  assert.match(result.text, /external content/);
});

test("Glob accepts an absolute base outside the workspace root", async () => {
  const root = workspace("path-outside-glob");
  const outsideDir = join(root, "..", "path-outside-glob-dir");
  mkdirSync(outsideDir, { recursive: true });
  writeFileSync(join(outsideDir, "notes.md"), "# note\n");

  const result = await tool("Glob").invoke(
    { pattern: "**/*.md", path: outsideDir },
    context(root),
  );
  assert.equal(result.isError, undefined);
  assert.match(result.text, /notes\.md/);
});

// ---------------------------------------------------------------------------
// 注册表一致性
// ---------------------------------------------------------------------------

test("default registry exposes every aligned tool exactly once", async () => {
  const root = workspace("registry");
  seed(root);
  const names = builtinTools.map((entry) => entry.name);
  assert.equal(new Set(names).size, names.length);
});
