import type { ChatAttachmentRef, WireConversationRow } from "@vela/shared";
import type { AttachmentContentReader } from "./attachment-store.js";
import type { ChatMessage, ContentPart } from "@vela/agent-core";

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
 *
 * 用户行携带附件时按类型还原：图片读回 base64 作为视觉输入，文本文件内联为
 * 带文件名的上下文块。附件文件被外部删除时静默跳过该附件（历史仍可继续）。
 */
export async function toChatHistory(
  rows: readonly WireConversationRow[],
  attachmentReader?: AttachmentContentReader,
): Promise<ChatMessage[]> {
  const history: ChatMessage[] = [];
  for (const row of rows) {
    if (row.kind === "userInput") {
      history.push({
        role: "user",
        content: await buildUserMessageContent(row.text, row.attachments, attachmentReader),
      });
    } else if (row.kind === "assistantText" && row.text.trim().length > 0) {
      history.push({ role: "assistant", content: row.text });
    }
  }
  return history;
}

/**
 * 用户消息内容：文本（含文本附件内联）或 文本 + 图片 parts。
 *
 * 没有图片时返回字符串：provider 对字符串与单 text part 的序列化不完全一致，
 * 纯文本消息没必要引入 content parts 形态。
 */
export async function buildUserMessageContent(
  text: string,
  attachments: readonly ChatAttachmentRef[] | undefined,
  attachmentReader?: AttachmentContentReader,
): Promise<string | ContentPart[]> {
  if (!attachments || attachments.length === 0 || !attachmentReader) {
    return text;
  }

  const imageParts: ContentPart[] = [];
  const textBlocks: string[] = [];
  for (const attachment of attachments) {
    if (attachment.kind === "image") {
      const dataBase64 = await attachmentReader.readImageBase64(attachment);
      if (dataBase64) {
        imageParts.push({ type: "image", mediaType: attachment.mediaType, dataBase64 });
      }
      continue;
    }
    const content = await attachmentReader.readTextContent(attachment);
    if (content === null) continue;
    textBlocks.push(`<attached-file name="${attachment.name}">\n${content}\n</attached-file>`);
  }

  const combinedText = textBlocks.length === 0 ? text : `${textBlocks.join("\n\n")}\n\n${text}`;
  if (imageParts.length === 0) {
    return combinedText;
  }

  const parts: ContentPart[] = [];
  if (combinedText.trim().length > 0) parts.push({ type: "text", text: combinedText });
  parts.push(...imageParts);
  return parts;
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
  // Bug 根因：Provider 适配器在流结尾抛 `new Error("Aborted")`（name 为
  // AbortError），而 DOMException 在 Node 里并不继承 Error；只认
  // `instanceof DOMException` 会把"用户停止"误判成 fault.turnFailed。
  // 中止是一类事实而不是一种构造函数，按 name 判定，两种来源都覆盖。
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error as { name?: unknown }).name === "AbortError"
  );
}
