import assert from "node:assert/strict";
import { test } from "node:test";
import {
  flattenWorkspaceFileTreeRows,
  type WorkspaceFileTreeNode,
} from "../src/workspace-file-tree/model.js";

/**
 * 文件树的展平与 compact folders。
 *
 * 覆盖两个容易回归的点：
 * - 只有子目录时才合并成一行（`src/main`），文件不会并进目录名；
 * - 合并行的后代深度要扣掉被省略的祖先层，否则子项会与父行同级。
 */

function node(
  relativePath: string,
  type: WorkspaceFileTreeNode["type"],
  depth: number,
): WorkspaceFileTreeNode {
  return {
    relativePath,
    name: relativePath.split("/").pop() ?? relativePath,
    type,
    depth,
  };
}

test("展开的目录按层级输出子项", () => {
  const rows = flattenWorkspaceFileTreeRows({
    childrenByDirectory: new Map([
      ["", [node("src", "directory", 0), node("README.md", "file", 0)]],
      ["src", [node("src/main.ts", "file", 1)]],
    ]),
    expandedPaths: new Set(["src"]),
    loadedDirectoryPaths: new Set(["", "src"]),
    loadingDirectoryPaths: new Set(),
    errorByDirectory: new Map(),
  });

  assert.deepEqual(
    rows.map((row) => `${row.relativePath}:${row.depth}:${row.expanded}`),
    ["src:0:true", "src/main.ts:1:false", "README.md:0:false"],
  );
});

test("单子目录链合并成一行，后代深度扣掉省略层", () => {
  const rows = flattenWorkspaceFileTreeRows({
    childrenByDirectory: new Map([
      ["", [node("src", "directory", 0)]],
      ["src", [node("src/main", "directory", 1)]],
      ["src/main", [node("src/main/index.ts", "file", 2)]],
    ]),
    expandedPaths: new Set(["src/main"]),
    loadedDirectoryPaths: new Set(["", "src", "src/main"]),
    loadingDirectoryPaths: new Set(),
    errorByDirectory: new Map(),
    flattenEmptyDirectories: true,
  });

  assert.deepEqual(
    rows.map((row) => `${row.relativePath}:${row.depth}:${row.expanded}`),
    ["src/main:0:true", "src/main/index.ts:1:false"],
  );
  assert.deepEqual(rows[0]?.compactedPaths, ["src", "src/main"]);
});

test("未展开时不输出子项", () => {
  const rows = flattenWorkspaceFileTreeRows({
    childrenByDirectory: new Map([
      ["", [node("src", "directory", 0)]],
      ["src", [node("src/main.ts", "file", 1)]],
    ]),
    expandedPaths: new Set(),
    loadedDirectoryPaths: new Set(["", "src"]),
    loadingDirectoryPaths: new Set(),
    errorByDirectory: new Map(),
  });

  assert.deepEqual(
    rows.map((row) => row.relativePath),
    ["src"],
  );
});
