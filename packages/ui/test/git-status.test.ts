import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildWorkspaceGitStatusIndex,
  getGitStatusIndicator,
  resolveWorkspaceFileGitStatus,
} from "../src/lib/gitStatus.js";

/**
 * 文件树 Git 装饰：porcelain code → 六种 UI 状态，目录按后代聚合。
 */

test("porcelain code 映射", () => {
  assert.equal(resolveWorkspaceFileGitStatus(" M"), "modified");
  assert.equal(resolveWorkspaceFileGitStatus("A "), "added");
  assert.equal(resolveWorkspaceFileGitStatus(" D"), "deleted");
  assert.equal(resolveWorkspaceFileGitStatus("R "), "renamed");
  assert.equal(resolveWorkspaceFileGitStatus("??"), "untracked");
  assert.equal(resolveWorkspaceFileGitStatus("!!"), "ignored");
  assert.equal(resolveWorkspaceFileGitStatus(""), null);
});

test("状态字母与 ZCode 一致", () => {
  assert.equal(getGitStatusIndicator("modified"), "M");
  assert.equal(getGitStatusIndicator("added"), "A");
  assert.equal(getGitStatusIndicator("deleted"), "D");
  assert.equal(getGitStatusIndicator("renamed"), "R");
  assert.equal(getGitStatusIndicator("untracked"), "U");
});

test("目录聚合后代状态并按优先级去重", () => {
  const index = buildWorkspaceGitStatusIndex([
    { path: "src/a.ts", status: " M" },
    { path: "src/b.ts", status: "??" },
    { path: "src/nested/c.ts", status: "D " },
    { path: "README.md", status: "A " },
  ]);

  assert.equal(index.fileStatus.get("src/a.ts"), "modified");
  assert.deepEqual(index.directoryStatuses.get("src"), [
    "modified",
    "deleted",
    "untracked",
  ]);
  assert.deepEqual(index.directoryStatuses.get("src/nested"), ["deleted"]);
  assert.deepEqual(index.directoryStatuses.get(""), [
    "modified",
    "added",
    "deleted",
    "untracked",
  ]);
});
