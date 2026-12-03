import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { resolveInsideWorkspace, resolveWorkspacePath, toDisplayPath } from "../src/tools/path.js";

// 路径解析可返回项目外的目标，实际读写由文件工具按会话授权和工作区边界裁决。

test("resolveWorkspacePath returns absolute paths as-is, even outside the root", () => {
  const root = resolve(join("work", "project"));
  const outside = resolve(join("work", "sibling", "notes.md"));

  assert.equal(
    resolveWorkspacePath({ rootPath: root, inputPath: outside }),
    outside,
  );
});

test("resolveWorkspacePath resolves relative paths against rootPath", () => {
  const root = resolve(join("work", "project"));

  assert.equal(
    resolveWorkspacePath({ rootPath: root, inputPath: "src/a.ts" }),
    resolve(root, "src/a.ts"),
  );
  assert.equal(
    resolveWorkspacePath({ rootPath: root, inputPath: join("..", "sibling") }),
    resolve(root, "..", "sibling"),
  );
});

test("resolveWorkspacePath rejects empty input", () => {
  assert.throws(
    () => resolveWorkspacePath({ rootPath: resolve("work"), inputPath: "   " }),
    /Path must not be empty/,
  );
});

test("toDisplayPath returns a workspace-relative path with forward slashes", () => {
  const root = resolve(join("work", "project"));
  const inside = resolve(root, "src/a.ts");

  assert.equal(toDisplayPath(root, inside), ["src", "a.ts"].join("/"));
});

test("toDisplayPath falls back to the absolute path for outside targets", () => {
  const root = resolve(join("work", "project"));
  const outside = resolve(join("work", "sibling", "notes.md"));

  assert.equal(toDisplayPath(root, outside), outside);
  assert.throws(() => resolveInsideWorkspace({ rootPath: root, inputPath: outside }), /outside/);
});
