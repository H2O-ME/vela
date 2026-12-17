import { z } from "zod";
import { idSchema, timestampSchema } from "../ids.js";

export const projectSchema = z
  .object({
    id: idSchema,
    name: z.string().min(1),
    rootPath: z.string().min(1),
    pinned: z.boolean(),
    position: z.number().int(),
    createdAt: timestampSchema,
    updatedAt: timestampSchema,
    lastOpenedAt: timestampSchema.nullable(),
  })
  .strict();

export type Project = z.infer<typeof projectSchema>;

export const projectAddInputSchema = z
  .object({
    rootPath: z.string().min(1),
    name: z.string().min(1).optional(),
  })
  .strict();

export type ProjectAddInput = z.infer<typeof projectAddInputSchema>;

export const projectUpdateInputSchema = z
  .object({
    projectId: idSchema,
    name: z.string().min(1).optional(),
    pinned: z.boolean().optional(),
  })
  .strict();

export type ProjectUpdateInput = z.infer<typeof projectUpdateInputSchema>;

/**
 * 工作区选择记录：启动恢复的唯一持久化位置（照 ZCode `lastActiveWorkspace` +
 * pane 级 `activeTaskId` 的 Vela 单窗口子集，只记一次选择，不复制会话状态）。
 * `sessionId` 为 null 表示上次位置就是新任务草稿；非空时只能指向
 * `projectId` 的有效会话，校验在 Host 仓储内完成。
 */
export const projectSelectionSchema = z
  .object({
    projectId: idSchema,
    sessionId: idSchema.nullable(),
  })
  .strict();

export type ProjectSelection = z.infer<typeof projectSelectionSchema>;

export const projectSelectionInputSchema = z
  .object({
    projectId: idSchema,
    sessionId: idSchema.nullable().optional(),
  })
  .strict();

export type ProjectSelectionInput = z.infer<typeof projectSelectionInputSchema>;

/**
 * 项目变更事件（ZCode 项目列表的推送态；会话事件同款模式）。
 * removed 只带 id：软删除后的项目行不再可靠，客户端按 id 移除。
 */
export const projectChangeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("upserted"), project: projectSchema }),
  z.object({ kind: z.literal("removed"), projectId: idSchema }),
]);

export type ProjectChange = z.infer<typeof projectChangeSchema>;
