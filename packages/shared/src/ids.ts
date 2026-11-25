import { z } from "zod";

/** 全局唯一标识；前缀便于日志与调试时肉眼区分实体类型。 */
export function createId(prefix: "prj" | "ses" | "msg" | "prt" | "evt" | "per" | "prov"): string {
  return `${prefix}_${crypto.randomUUID().replaceAll("-", "")}`;
}

export function nowMs(): number {
  return Date.now();
}

export const idSchema = z.string().min(1);
export const timestampSchema = z.number().int().nonnegative();
