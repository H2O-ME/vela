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
 * 项目变更事件（ZCode 项目列表的推送态；会话事件同款模式）。
 * removed 只带 id：软删除后的项目行不再可靠，客户端按 id 移除。
 */
export const projectChangeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("upserted"), project: projectSchema }),
  z.object({ kind: z.literal("removed"), projectId: idSchema }),
]);

export type ProjectChange = z.infer<typeof projectChangeSchema>;
