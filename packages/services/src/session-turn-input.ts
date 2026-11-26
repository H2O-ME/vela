import type { WireConversationRow } from "@vela/shared";
import type { ChatMessage } from "@vela/agent-core";

/**
 * 一轮执行的输入与收尾辅助：历史水合、系统提示、自动标题、中止判定。
 *
 * 从 `session-runtime.ts` 拆出：这些函数与编排状态无关，是纯变换，
 * 混在 runtime 里既让文件超长，也让"历史怎么重建"难以单独验证。
 */

/**
 * 把持久化的行还原成模型可见的对话历史。
 *
 * 只取 userInput 与 assistantText：工具调用行不重建，原因是工具结果属于
 * "上一轮执行的证据"，重新喂给模型既浪费 token，也可能让它误以为工具刚刚执行过。
 * 与 ZCode 一致——它的 history hydrator 同样只挑 provider-visible 的内容。
 */
export function toChatHistory(rows: readonly WireConversationRow[]): ChatMessage[] {
  const history: ChatMessage[] = [];
  for (const row of rows) {
    if (row.kind === "userInput") {
      history.push({ role: "user", content: row.text });
    } else if (row.kind === "assistantText" && row.text.trim().length > 0) {
      history.push({ role: "assistant", content: row.text });
    }
  }
  return history;
}

export function buildSystemPrompt(rootPath: string): string {
  return [
    "You are Vela, an AI coding agent running on the user's desktop.",
    "You have tools to read, write, and edit files, search the workspace, and run shell commands.",
    "All file paths may be given relative to the workspace root.",
    "Be concise. Prefer doing over explaining. Verify your changes when practical.",
    "",
    "Workspace root: " + rootPath,
  ].join("\n");
}

/** 自动标题：首条输入压缩成一行，过长截断（ZCode 同样是纯规则，不额外调模型）。 */
export function deriveTitle(text: string): string {
  const single = text.replace(/\s+/g, " ").trim();
  if (single.length <= 60) return single;
  return single.slice(0, 57) + "...";
}

export function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}
