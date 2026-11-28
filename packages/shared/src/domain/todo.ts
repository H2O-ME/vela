import { z } from "zod";

/**
 * 会话任务清单（ZCode `contracts/tools/todo.ts` 的 Vela 子集）。
 *
 * TodoWrite 每次提交完整清单（整体替换），Runtime 持有并随快照/state.updated
 * 推给 UI。这里不限制 in_progress 数量：ZCode 为多 subagent / 并行任务保留
 * 多条 in_progress，把限制放在模型提示里。
 */
export const todoStatusSchema = z.enum(["pending", "in_progress", "completed"]);
export type TodoStatus = z.infer<typeof todoStatusSchema>;

export const todoPrioritySchema = z.enum(["high", "medium", "low"]);
export type TodoPriority = z.infer<typeof todoPrioritySchema>;

export const todoItemSchema = z
  .object({
    content: z.string().min(1),
    status: todoStatusSchema,
    priority: todoPrioritySchema,
  })
  .strict();

export type TodoItem = z.infer<typeof todoItemSchema>;

export interface TodoSummary {
  total: number;
  pending: number;
  inProgress: number;
  completed: number;
}

export function summarizeTodos(todos: readonly TodoItem[]): TodoSummary {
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
