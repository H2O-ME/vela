import { z } from "zod";
import { idSchema, timestampSchema } from "../ids.js";
import { modelSelectionSchema } from "./model.js";

export const sessionStatusSchema = z.enum([
  "idle",
  "running",
  "waiting_approval",
  "cancelled",
  "error",
]);

export type SessionStatus = z.infer<typeof sessionStatusSchema>;

export const sessionSchema = z
  .object({
    id: idSchema,
    projectId: idSchema,
    title: z.string(),
    titleLocked: z.boolean(),
    status: sessionStatusSchema,
    model: modelSelectionSchema.nullable(),
    archived: z.boolean(),
    createdAt: timestampSchema,
    updatedAt: timestampSchema,
  })
  .strict();

export type Session = z.infer<typeof sessionSchema>;

export const sessionCreateInputSchema = z
  .object({
    projectId: idSchema,
    title: z.string().optional(),
    model: modelSelectionSchema.nullable().optional(),
  })
  .strict();

export type SessionCreateInput = z.infer<typeof sessionCreateInputSchema>;

export const sessionPatchInputSchema = z
  .object({
    sessionId: idSchema,
    title: z.string().min(1).optional(),
    archived: z.boolean().optional(),
    model: modelSelectionSchema.nullable().optional(),
  })
  .strict();

export type SessionPatchInput = z.infer<typeof sessionPatchInputSchema>;

export const sessionListQuerySchema = z
  .object({
    projectId: idSchema.optional(),
    includeArchived: z.boolean().optional(),
  })
  .strict();

export type SessionListQuery = z.infer<typeof sessionListQuerySchema>;
