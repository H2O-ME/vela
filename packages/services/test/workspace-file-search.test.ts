import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { FileSystemService } from "@vela/services/node";

/**
 * workspace 文件搜索（composer `@` 引用的数据源）。
 *
 * 这里守的是那条 bug 的回归边界：旧实现用 `listWorkspaceFiles`
 * （"取前 4000 条就停"的 DFS 快照），大仓库里靠后的文件永远进不了候选集。
 * `searchWorkspaceFiles` 建的是全量索引，必须能搜到遍历顺序末尾的文件。
 */

const root = mkdtempSync(join(tmpdir(), "vela-filesearch-"));
process.on("exit", () => {
  rmSync(root, { recursive: true, force: true });
});

const files = new FileSystemService();

// 造出"靠后目录 + 大量文件"的形状：aa..zz 26 个目录，各 60 个文件，
// zzz 目录单独放一个目标文件——按字母序它排在最后。
for (const prefix of "abcdefghijklmnopqrstuvwxyz") {
  const dir = join(root, `${prefix}${prefix}`);
  mkdirSync(dir, { recursive: true });
  for (let index = 0; index < 60; index += 1) {
    writeFileSync(join(dir, `sample-${index}.txt`), "x");
  }
}
mkdirSync(join(root, "zzz"), { recursive: true });
writeFileSync(join(root, "zzz", "needle-handler.ts"), "export {};\n");
mkdirSync(join(root, "node_modules", "ignored"), { recursive: true });
writeFileSync(join(root, "node_modules", "ignored", "needle.ts"), "x");

test("searchWorkspaceFiles：能搜到遍历顺序末尾的文件（旧 4000 条截断会漏）", async () => {
  const result = await files.searchWorkspaceFiles({
    rootPath: root,
    query: "needle",
  });
  assert.ok(
    result.files.includes("zzz/needle-handler.ts"),
    "深目录里的文件必须能被搜到",
  );
});

test("searchWorkspaceFiles：忽略 node_modules 等固定排除目录", async () => {
  const result = await files.searchWorkspaceFiles({
    rootPath: root,
    query: "needle",
  });
  assert.ok(
    !result.files.some((path) => path.startsWith("node_modules/")),
    "排除目录不应进入索引",
  );
});

test("searchWorkspaceFiles：空 query 给预览条数，且按 limit 截断", async () => {
  const result = await files.searchWorkspaceFiles({
    rootPath: root,
    query: "",
    limit: 10,
  });
  assert.equal(result.files.length, 10);
  // 空 query 返回字母序前 N 条，稳定且与遍历顺序无关。
  assert.deepEqual(
    result.files,
    [...result.files].sort((a, b) => a.localeCompare(b)),
  );
});

test("searchWorkspaceFiles：文件名命中排在仅路径命中之前", async () => {
  mkdirSync(join(root, "pathonly"), { recursive: true });
  writeFileSync(join(root, "pathonly", "payload-key.ts"), "x");
  writeFileSync(join(root, "payload.ts"), "x");
  const result = await files.searchWorkspaceFiles({
    rootPath: root,
    query: "payload",
    // 索引在先前用例里已建立；这里必须重建才能看到刚写的两个文件。
    refresh: true,
  });
  const fileIndex = result.files.indexOf("payload.ts");
  const pathIndex = result.files.indexOf("pathonly/payload-key.ts");
  assert.ok(fileIndex >= 0 && pathIndex >= 0);
  assert.ok(fileIndex < pathIndex, "文件名命中应优先于目录路径命中");
});

test("searchWorkspaceFiles：refresh 重建索引，能看到新建的文件", async () => {
  await files.searchWorkspaceFiles({ rootPath: root, query: "fresh" });
  writeFileSync(join(root, "zzz", "fresh-file.ts"), "x");
  const cached = await files.searchWorkspaceFiles({
    rootPath: root,
    query: "fresh",
  });
  assert.equal(cached.files.includes("zzz/fresh-file.ts"), false);
  const refreshed = await files.searchWorkspaceFiles({
    rootPath: root,
    query: "fresh",
    refresh: true,
  });
  assert.ok(refreshed.files.includes("zzz/fresh-file.ts"));
});
