import type { TodoItem, TodoStatus } from "@vela/shared";
import type { AgentTool } from "../tool.js";
import { parseArgs } from "./input.js";

/**
 * 会话任务清单工具（照 ZCode `tool/handlers/todo.ts`）。
 *
 * TodoWrite 每次提交**完整清单**（整体替换），TodoRead 只读。清单由 runtime
 * 持有并随会话状态推送，UI 用它显示「已完成 N/M」的计划胶囊。
 * 两个工具都无副作用、不询问权限；它们只改会话内的展示状态。
 */

const TODO_STATUSES: readonly TodoStatus[] = [
  "pending",
  "in_progress",
  "completed",
];
const TODO_PRIORITIES = ["high", "medium", "low"] as const;

function parseTodos(args: unknown): TodoItem[] {
  const input = parseArgs(args);
  const raw = input.todos;
  if (!Array.isArray(raw)) throw new Error("todos must be an array");
  return raw.map((entry, index) => {
    if (typeof entry !== "object" || entry === null) {
      throw new Error(`todos[${index}] must be an object`);
    }
    const record = entry as Record<string, unknown>;
    const content =
      typeof record.content === "string" ? record.content.trim() : "";
    if (content.length === 0)
      throw new Error(`todos[${index}].content must be non-empty`);
    const status = record.status;
    if (!TODO_STATUSES.includes(status as TodoStatus)) {
      throw new Error(
        `todos[${index}].status must be pending | in_progress | completed`,
      );
    }
    const priority = record.priority;
    if (
      !TODO_PRIORITIES.includes(priority as (typeof TODO_PRIORITIES)[number])
    ) {
      throw new Error(`todos[${index}].priority must be high | medium | low`);
    }
    return {
      content,
      status: status as TodoStatus,
      priority: priority as TodoItem["priority"],
    };
  });
}

function summarize(todos: readonly TodoItem[]) {
  let pending = 0;
  let inProgress = 0;
  let completed = 0;
  for (const todo of todos) {
    if (todo.status === "pending") pending += 1;
    else if (todo.status === "in_progress") inProgress += 1;
    else completed += 1;
  }
  return { total: todos.length, pending, inProgress, completed };
}

export const todoReadTool: AgentTool = {
  name: "TodoRead",
  description: "Read the current session todo list",
  sideEffect: "none",
  concurrentSafe: true,
  needsApproval: false,
  inputSchema: {
    type: "object",
    properties: {},
    additionalProperties: false,
  },
  async invoke(_args, context) {
    return { text: JSON.stringify({ todos: context.readTodos?.() ?? [] }) };
  },
};

export const todoWriteTool: AgentTool = {
  name: "TodoWrite",
  description: [
    "Create and update a task list for the current session. The list is rendered to the user as your working plan.",
    "",
    '- Each todo has `content`, `status` ("pending" | "in_progress" | "completed"), and `priority` ("high" | "medium" | "low").',
    "- Send the full list each call; it replaces the previous one.",
    "- Keep exactly one item in_progress unless steps genuinely run in parallel.",
    "- Use it for multi-step work; mark items completed as soon as they are done.",
  ].join("\n"),
  sideEffect: "none",
  needsApproval: false,
  inputSchema: {
    type: "object",
    properties: {
      todos: {
        type: "array",
        description: "The complete updated todo list",
        items: {
          type: "object",
          properties: {
            content: {
              type: "string",
              description: "Brief description of the task",
            },
            status: {
              type: "string",
              enum: ["pending", "in_progress", "completed"],
              description: "Current status of the task",
            },
            priority: {
              type: "string",
              enum: ["high", "medium", "low"],
              description: "Priority level of the task",
            },
          },
          required: ["content", "status", "priority"],
          additionalProperties: false,
        },
      },
    },
    required: ["todos"],
    additionalProperties: false,
  },
  async invoke(args, context) {
    const todos = parseTodos(args);
    const oldTodos = context.readTodos?.() ?? [];
    context.writeTodos?.(todos);
    return {
      text: JSON.stringify({ oldTodos, todos, summary: summarize(todos) }),
    };
  },
};
