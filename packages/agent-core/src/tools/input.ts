import type { ToolResult } from "../tool.js";

/**
 * 工具入参的通用解析辅助。
 *
 * 从 `files.ts` 拆出来：Glob/Grep 与 Read/Write/Edit 都要用同一套
 * 错误文案与类型检查，复制一份迟早出现"Write 报 A、Edit 报 B"的漂移。
 */

export function parseArgs(args: unknown): Record<string, unknown> {
  if (typeof args !== "object" || args === null || Array.isArray(args)) {
    throw new Error("Tool arguments must be a JSON object");
  }
  return args as Record<string, unknown>;
}

export function requireString(
  input: Record<string, unknown>,
  key: string,
  allowEmpty = false,
): string {
  const value = input[key];
  if (typeof value !== "string") throw new Error("Missing required string field: " + key);
  if (!allowEmpty && value.trim().length === 0) {
    throw new Error("Field must not be empty: " + key);
  }
  return value;
}

export function optionalInteger(input: Record<string, unknown>, key: string): number | undefined {
  const value = input[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new Error("Field must be a non-negative integer: " + key);
  }
  return value;
}

export function errorResult(message: string): ToolResult {
  return { text: message, isError: true };
}

export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
