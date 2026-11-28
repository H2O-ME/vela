import assert from "node:assert/strict";
import { test } from "node:test";
import type { TodoItem } from "@vela/shared";
import { todoReadTool, todoWriteTool } from "../src/tools/todo.js";
import type { ToolContext } from "../src/tool.js";

/**
 * 会话任务清单工具（ZCode TodoWrite / TodoRead）：
 * 整体替换、summary 计数、非法状态拒绝、未注入会话存储时可安全读取。
 */

const baseContext = {
  rootPath: process.cwd(),
  sessionId: "ses_test",
  signal: new AbortController().signal,
  reportProgress: () => undefined,
  readFileState: new Map(),
} satisfies ToolContext;

const todos: TodoItem[] = [
  { content: "读代码", status: "completed", priority: "high" },
  { content: "改实现", status: "in_progress", priority: "high" },
  { content: "补测试", status: "pending", priority: "medium" },
];

test("TodoRead 未注入存储时返回空清单", async () => {
  const result = await todoReadTool.invoke({}, baseContext);
  assert.deepEqual(JSON.parse(result.text), { todos: [] });
});

test("TodoWrite 整体替换并返回旧值、新值与 summary", async () => {
  const written: TodoItem[][] = [];
  const context: ToolContext = {
    ...baseContext,
    readTodos: () => written.at(-1) ?? [],
    writeTodos: (next) => written.push(next),
  };

  await todoWriteTool.invoke({ todos }, context);
  const result = await todoWriteTool.invoke({ todos: [todos[0]!] }, context);

  const payload = JSON.parse(result.text) as {
    oldTodos: TodoItem[];
    todos: TodoItem[];
    summary: {
      total: number;
      completed: number;
      pending: number;
      inProgress: number;
    };
  };
  assert.equal(payload.oldTodos.length, 3);
  assert.equal(payload.todos.length, 1);
  assert.deepEqual(payload.summary, {
    total: 1,
    pending: 0,
    inProgress: 0,
    completed: 1,
  });
});

test("TodoWrite 拒绝非法 status / priority / 空内容", async () => {
  const context: ToolContext = { ...baseContext, writeTodos: () => undefined };
  await assert.rejects(
    () =>
      todoWriteTool.invoke(
        { todos: [{ content: "x", status: "doing", priority: "high" }] },
        context,
      ),
    /status/,
  );
  await assert.rejects(
    () =>
      todoWriteTool.invoke(
        { todos: [{ content: "x", status: "pending", priority: "urgent" }] },
        context,
      ),
    /priority/,
  );
  await assert.rejects(
    () =>
      todoWriteTool.invoke(
        { todos: [{ content: "  ", status: "pending", priority: "low" }] },
        context,
      ),
    /content/,
  );
});
