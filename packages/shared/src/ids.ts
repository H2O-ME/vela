import { z } from "zod";

/** `q` = 会话输入队列项（ZCode `queueItemId`）；`att` = composer 附件引用。 */
export function createId(
  prefix: "prj" | "ses" | "msg" | "prt" | "evt" | "per" | "prov" | "q" | "att",
): string {
  return `${prefix}_${crypto.randomUUID().replaceAll("-", "")}`;
}

export function nowMs(): number {
  return Date.now();
}

export const idSchema = z.string().min(1);
export const timestampSchema = z.number().int().nonnegative();
