import { z } from "zod";

export const gitSourceIdSchema = z.enum(["unstaged", "staged"]);
export type GitSourceId = z.infer<typeof gitSourceIdSchema>;
export const gitDiffQuerySchema = z.object({
  rootPath: z.string().min(1), path: z.string().min(1).optional(), sourceId: gitSourceIdSchema.optional(),
}).strict();
export type GitDiffQuery = z.infer<typeof gitDiffQuerySchema>;
export const gitChangesQuerySchema = z.object({ rootPath: z.string().min(1) }).strict();
export const gitChangesResultSchema = z.object({
  branch: z.string().nullable(),
  changes: z.array(z.object({
    path: z.string(), sourceId: gitSourceIdSchema, status: z.string(),
    added: z.number().int().nonnegative(), removed: z.number().int().nonnegative(),
  }).strict()),
}).strict();
export type GitChangesResult = z.infer<typeof gitChangesResultSchema>;
export type GitFileChange = GitChangesResult["changes"][number];
