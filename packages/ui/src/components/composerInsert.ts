/**
 * Composer 插入纯逻辑（从 ComposerAssist.tsx 拆出 —— 单文件超出架构
 * 600 行上限；聚焦/光标副作用仍留在 hook，这里只算文本变换）。
 */
import {
  extractActivePromptInputTrigger,
  replaceActivePromptInputToken,
} from "../lib/promptInputTriggers.js";

export interface InsertContext {
  value: string;
  selectionStart: number;
  selectionEnd: number;
}

/** 在活动 token 处替换或直接插入；返回新文本与光标位置。 */
export function applyInsert(input: {
  ctx: InsertContext;
  trigger: "/" | "@";
  value: string;
}): { text: string; cursorOffset: number } {
  const { ctx, trigger, value } = input;
  const before = ctx.value.slice(0, ctx.selectionStart);
  const after = ctx.value.slice(ctx.selectionEnd);
  const replacement = replaceActivePromptInputToken(before, after, {
    trigger,
    value,
  });
  if (replacement) return replacement;
  const insert = trigger === "/" || trigger === "@" ? `${value} ` : value;
  return {
    text: `${before}${insert}${after}`,
    cursorOffset: before.length + insert.length,
  };
}

/** 切下活动 /token，返回剩余草稿与参数（App 命令执行用）。 */
export function cutSlashToken(input: {
  ctx: InsertContext;
}): { remaining: string; tokenStart: number; args: string } {
  const { ctx } = input;
  const before = ctx.value.slice(0, ctx.selectionStart);
  const trigger = extractActivePromptInputTrigger(before);
  if (trigger && trigger.trigger === "/") {
    const tokenStart = before.length - trigger.query.length - 1;
    const remaining = `${before.slice(0, tokenStart)}${ctx.value.slice(ctx.selectionEnd)}`;
    return { remaining, tokenStart, args: remaining.trim() };
  }
  return { remaining: ctx.value, tokenStart: ctx.selectionStart, args: ctx.value.trim() };
}
