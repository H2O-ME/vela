import assert from "node:assert/strict";
import { test } from "node:test";
import type { Session } from "@vela/shared";
import {
  compareSessionListItemsWithRunningFirst,
  isSessionRowActive,
} from "../src/lib/taskListOrdering.js";

/**
 * 两层排序回归（照 ZCode `lib/taskListOrdering.ts` 的语义）：
 * 运行中置顶且按 createdAt 稳定排序；非运行层按 updatedAt 降序、id 兜底。
 */

function session(input: {
  id: string;
  phase: Session["phase"];
  createdAt: number;
  updatedAt: number;
}): Session {
  return {
    id: input.id,
    projectId: "p1",
    title: input.id,
    titleSource: "default",
    phase: input.phase,
    createdAt: input.createdAt,
    updatedAt: input.updatedAt,
    permissionMode: "build",
    archived: false,
  } as unknown as Session;
}

test("运行中的会话整体置顶，且不随 updatedAt 互换位置", () => {
  const a = session({ id: "s-a", phase: "running", createdAt: 100, updatedAt: 500 });
  const b = session({ id: "s-b", phase: "running", createdAt: 200, updatedAt: 100 });
  // b 创建更晚：即使 a 的 updatedAt 更新，b 仍排前面。
  assert.equal(Math.sign(compareSessionListItemsWithRunningFirst(a, b)), 1);
  assert.equal(Math.sign(compareSessionListItemsWithRunningFirst(b, a)), -1);
});

test("运行层与非运行层之间只按运行态分序", () => {
  const running = session({ id: "s-run", phase: "running", createdAt: 1, updatedAt: 1 });
  const done = session({ id: "s-done", phase: "completedSuccess", createdAt: 9, updatedAt: 9 });
  assert.equal(Math.sign(compareSessionListItemsWithRunningFirst(running, done)), -1);
  assert.equal(Math.sign(compareSessionListItemsWithRunningFirst(done, running)), 1);
});

test("非运行层按 updatedAt 降序，updatedAt 相同比 createdAt，再相同按 id 稳定", () => {
  const x = session({ id: "s-x", phase: "completedSuccess", createdAt: 1, updatedAt: 10 });
  const y = session({ id: "s-y", phase: "error", createdAt: 2, updatedAt: 10 });
  const z = session({ id: "s-z", phase: "completedSuccess", createdAt: 2, updatedAt: 20 });
  assert.equal(Math.sign(compareSessionListItemsWithRunningFirst(z, x)), -1);
  // updatedAt 相同：createdAt 新的在前。
  assert.equal(Math.sign(compareSessionListItemsWithRunningFirst(y, x)), -1);
  // 全相同：id 倒序，稳定且不随事件变化。
  const y2 = session({ id: "s-y", phase: "error", createdAt: 2, updatedAt: 10 });
  assert.equal(compareSessionListItemsWithRunningFirst(y, y2), 0);
});

test("prewarming 计入运行层（ZCode taskListRowActivity 同口径）", () => {
  assert.equal(isSessionRowActive(session({ id: "s", phase: "prewarming", createdAt: 1, updatedAt: 1 })), true);
  assert.equal(isSessionRowActive(session({ id: "s", phase: "draft", createdAt: 1, updatedAt: 1 })), false);
});
