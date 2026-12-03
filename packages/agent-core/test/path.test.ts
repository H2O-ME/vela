import assert from "node:assert/strict";
import { join, resolve, sep } from "node:path";
import { test } from "node:test";
import { resolveWorkspacePath, toDisplayPath } from "../src/tools/path.js";

/**
 * 路径解析策略的契约测试（对齐 ZCode `tool/path-policy.ts`）。
 *
 * ZCode 的 `resolveWorkspacePath` 只做规范化：绝对路径原样返回，相对路径
 * 基于工作目录解析，**不夹取到工作区内**。Vela 曾无条件夹取，导致
 * yolo「完全访问」档也读不到工作区外文件（模型误报"Read 限制在工作区内"）。
 */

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
  // 展示回退不影响访问授权：越界绝对路径仍可被 resolveWorkspacePath 规范化。
  assert.equal(
    resolveWorkspacePath({ rootPath: root, inputPath: outside }),
    outside,
  );
});
