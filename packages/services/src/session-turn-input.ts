import type { ChatAttachmentRef, WireConversationRow } from "@vela/shared";
import type { AttachmentContentReader } from "./attachment-store.js";
import type { ChatMessage, ContentPart, ToolCallPart } from "@vela/agent-core";
import { buildCompactSummaryMessage } from "./session-compaction.js";

/**
 * 一轮执行的输入与收尾辅助：历史水合、系统提示、自动标题、中止判定。
 *
 * 从 `session-runtime.ts` 拆出：这些函数与编排状态无关，是纯变换，
 * 混在 runtime 里既让文件超长，也让"历史怎么重建"难以单独验证。
 */

type AssistantPart = { type: "text"; text: string } | ToolCallPart;

export class UnavailableAttachmentError extends Error {
  constructor(name: string) {
    super(`无法读取附件「${name}」，请重新添加后再发送。`);
  }
}

export interface HydratedChatHistory {
  messages: ChatMessage[];
  /**
   * 与 `messages` 同索引的来源标记（ZCode `originEntries`/`sourceEntries`
   * 的对应物）：压缩摘要为 `compact_summary`，系统提醒行为行 `source`
   * （`skills_listing` / `agent_listing`），其余为 undefined。
   * 供上下文分项分类（agent-core `classifyContextComposition`）按来源归因。
   */
  messageSources: (string | undefined)[];
  /** 存在更早的原文轮次时，记录最近用户输入在模型消息和持久行中的起点。 */
  retainedTurn?: { messageIndex: number; rowId: number; turnId: string };
}

/**
 * 把持久化的行还原成模型可见的对话历史。
 *
 * 对齐 ZCode 的 provider-visible 规则：不只看 user/assistant 文本，还要把
 * 工具调用与结果按顺序重建。只喂文本会让模型在第二轮忘掉"刚才执行过什么"，
 * 从而重复读文件、重复跑命令；只喂 assistant 的工具调用而不喂结果则会被
 * OpenAI 判成缺失 tool 响应（400）。
 *
 * 顺序规则：
 * - assistant 文本与 tool-call 在同一 assistant 消息里，按行序排列；
 * - 出现工具结果后，再出现的正文属于下一条 assistant 消息（模型在两段之间
 *   看到了工具输出）；
 * - 工具没跑完（inputStreaming/pendingApproval/running）时补一条 error 结果，
 *   保证每个 tool-call 都有配对响应；
 * - reasoning 与 timelineMarker 不进历史（ZCode 同样只保留 provider-visible 内容）。
 *
 * 用户行携带附件时按类型还原：图片读回 base64 作为视觉输入，文本文件内联为
 * 带文件名的上下文块。附件文件被外部删除时静默跳过该附件（历史仍可继续）。
 */
export async function hydrateChatHistory(
  rows: readonly WireConversationRow[],
  attachmentReader?: AttachmentContentReader,
): Promise<HydratedChatHistory> {
  const history: ChatMessage[] = [];
  const messageSources: (string | undefined)[] = [];
  let retainedTurn: HydratedChatHistory["retainedTurn"];
  let hasUserTurn = false;
  let parts: AssistantPart[] = [];
  let toolResults: ChatMessage[] = [];

  const flush = (): void => {
    if (parts.length > 0) {
      history.push({ role: "assistant", content: parts });
      messageSources.push(undefined);
    }
    if (toolResults.length > 0) {
      history.push(...toolResults);
      for (let index = 0; index < toolResults.length; index += 1) {
        messageSources.push(undefined);
      }
    }
    parts = [];
    toolResults = [];
  };

  const marker = rows.findLast(
    (row) => row.kind === "timelineMarker" && row.marker.status === "success" && row.marker.summary !== undefined,
  );
  let preservedFrom = 0;
  if (marker?.kind === "timelineMarker" && marker.marker.summary !== undefined) {
    history.push(buildCompactSummaryMessage(marker.marker.summary));
    messageSources.push("compact_summary");
    // 旧 marker 挂在被保留的最后一轮。该轮无输入行时沿用旧摘要边界。
    preservedFrom = marker.marker.preservedFromRowId ?? rows.findLast(
      (row) => row.kind === "userInput" && row.turnId === marker.turnId && row.rowId < marker.rowId,
    )?.rowId ?? marker.rowId + 1;
  }

  for (const row of rows) {
    if (row.rowId < preservedFrom) continue;
    if (row.kind === "userInput") {
      flush();
      if (hasUserTurn) {
        retainedTurn = { messageIndex: history.length, rowId: row.rowId, turnId: row.turnId };
      }
      hasUserTurn = true;
      history.push({
        role: "user",
        content: await buildUserMessageContent(
          row.modelInput ?? row.textWithSkillContext ?? row.text,
          row.attachments,
          attachmentReader,
        ),
      });
      messageSources.push(undefined);
      continue;
    }

    // 系统提醒（技能清单等）：不进 UI，但要进模型历史。
    //
    // 照 ZCode `provider-request-messages.ts:320-337`：持久化的是**未包装**原文，
    // provider 请求时才包成 `<system-reminder>` 且 role 为 `user`。
    // 先 flush 保证它与相邻的 assistant / tool 段各自独立成条——
    // 提醒夹在工具结果中间时若并入同一段，模型会以为提醒是工具输出的一部分。
    if (row.kind === "systemReminder") {
      if (row.text.trim().length === 0) continue;
      flush();
      history.push({
        role: "user",
        content: `<system-reminder>\n${row.text}\n</system-reminder>`,
      });
      messageSources.push(row.source);
      continue;
    }

    if (row.kind === "assistantText") {
      if (row.text.trim().length === 0) continue;
      // 工具结果之后又出现的正文属于新的 assistant 消息。
      if (toolResults.length > 0) flush();
      parts.push({ type: "text", text: row.text });
      continue;
    }

    if (row.kind !== "toolCall") continue;

    parts.push({
      type: "toolCall",
      toolCallId: row.toolCallId,
      toolName: row.toolName,
      inputText:
        row.inputText.trim().length > 0
          ? row.inputText
          : JSON.stringify(row.input ?? {}),
    });
    toolResults.push(toToolResultMessage(row));
  }

  flush();
  return { messages: history, messageSources, retainedTurn };
}

function toToolResultMessage(
  row: Extract<WireConversationRow, { kind: "toolCall" }>,
): ChatMessage {
  const base = {
    role: "tool" as const,
    toolCallId: row.toolCallId,
    toolName: row.toolName,
  };
  if (row.status === "success") {
    return { ...base, content: row.output?.text ?? "" };
  }
  if (row.status === "error") {
    return {
      ...base,
      content: row.output?.text ?? row.error?.message ?? "Tool failed",
      isError: true,
    };
  }
  if (row.status === "cancelled") {
    return { ...base, content: row.output?.text ?? "Cancelled", isError: true };
  }
  // 历史里的"还在跑"一定是被中断的轮：补一条失败结果，避免 dangling tool-call。
  return { ...base, content: "The tool call did not complete.", isError: true };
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
  missing: "skip" | "error" = "skip",
): Promise<string | ContentPart[]> {
  if (!attachments?.length) {
    return text;
  }

  const imageParts: ContentPart[] = [];
  const textBlocks: string[] = [];
  for (const attachment of attachments) {
    const content = attachment.kind === "image"
      ? await attachmentReader?.readImageBase64(attachment)
      : await attachmentReader?.readTextContent(attachment);
    if (content == null) {
      if (missing === "error") throw new UnavailableAttachmentError(attachment.name);
      continue;
    }
    if (attachment.kind === "image") {
      imageParts.push({ type: "image", mediaType: attachment.mediaType, dataBase64: content });
      continue;
    }
    textBlocks.push(
      `<attached-file name="${attachment.name}">\n${content}\n</attached-file>`,
    );
  }

  const combinedText =
    textBlocks.length === 0 ? text : `${textBlocks.join("\n\n")}\n\n${text}`;
  if (imageParts.length === 0) {
    return combinedText;
  }

  const parts: ContentPart[] = [];
  if (combinedText.trim().length > 0)
    parts.push({ type: "text", text: combinedText });
  parts.push(...imageParts);
  return parts;
}

/**
 * 组装系统提示词。
 *
 * `append` 是 child 的 profile 身份层（ZCode child runtime 的 systemPrompt 由
 * profile 驱动，如 Explore 的只读禁令）；父回合不传。
 */
export function buildSystemPrompt(rootPath: string, append?: string): string {
  const base = [
    "You are Vela, an AI coding agent running on the user's desktop.",
    "You have tools to read, write, and edit files, search the workspace, and run shell commands.",
    "All file paths may be given relative to the workspace root.",
    "Be concise. Prefer doing over explaining. Verify your changes when practical.",
    "",
    "Workspace root: " + rootPath,
  ].join("\n");
  return append ? `${base}\n\n${append}` : base;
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
