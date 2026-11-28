import type { ModelMessage, ToolResultPart, ToolCallPart as SdkToolCallPart, TextPart } from "ai";
import type { ChatMessage } from "@vela/agent-core";

/**
 * 中立的 ChatMessage → AI SDK ModelMessage。
 *
 * 关键点：tool 结果必须带 toolCallId 与 toolName，且 assistant 的 tool-call 与
 * tool 结果必须一一对应。漏掉任何一侧，OpenAI 会返回 400，Anthropic 会报
 * 无效 content block —— 而这类错误信息通常很晦涩，所以在转换阶段就要求完整。
 *
 * 用户消息里的图片走 AI SDK 的 image part（data URL 形式）：OpenAI 兼容适配器
 * 映射为 `image_url`，Anthropic 适配器映射为 base64 source block。
 */
export function toModelMessages(messages: readonly ChatMessage[]): ModelMessage[] {
  return messages.map(toModelMessage);
}

function toModelMessage(message: ChatMessage): ModelMessage {
  if (message.role === "user") {
    if (typeof message.content === "string") {
      return { role: "user", content: message.content };
    }

    const content: Array<TextPart | { type: "image"; image: string; mediaType: string }> = [];
    for (const part of message.content) {
      if (part.type === "text") {
        if (part.text) content.push({ type: "text", text: part.text });
        continue;
      }
      if (part.type === "image") {
        content.push({
          type: "image",
          image: `data:${part.mediaType};base64,${part.dataBase64}`,
          mediaType: part.mediaType,
        });
      }
    }
    // 纯文本历史保持字符串形态：部分 provider 对单 text part 数组的序列化
    // 与字符串不同，历史消息没必要引入这种差异。
    if (content.length === 0) return { role: "user", content: flattenText(message.content) };
    if (content.length === 1 && content[0]?.type === "text") {
      return { role: "user", content: content[0].text };
    }
    return { role: "user", content };
  }

  if (message.role === "tool") {
    if (!message.toolCallId || !message.toolName) {
      throw new Error("Tool message requires toolCallId and toolName");
    }
    const part: ToolResultPart = {
      type: "tool-result",
      toolCallId: message.toolCallId,
      toolName: message.toolName,
      // 照 ZCode transform：失败结果用 error-text，模型才能区分
      // "工具成功但输出难看"与"工具失败"。
      output: message.isError
        ? {
            type: "error-text",
            value: typeof message.content === "string" ? message.content : flattenText(message.content),
          }
        : {
            type: "text",
            value: typeof message.content === "string" ? message.content : flattenText(message.content),
          },
    };
    return { role: "tool", content: [part] };
  }

  // assistant：文本与工具调用混合在同一轮，顺序即模型输出顺序。
  const content: Array<TextPart | SdkToolCallPart> = [];
  if (typeof message.content === "string") {
    if (message.content) content.push({ type: "text", text: message.content });
  } else {
    for (const part of message.content) {
      if (part.type === "text") {
        if (part.text) content.push({ type: "text", text: part.text });
        continue;
      }
      if (part.type === "image") continue;
      content.push({
        type: "tool-call",
        toolCallId: part.toolCallId,
        toolName: part.toolName,
        input: parseToolInput(part.inputText),
      });
    }
  }

  return { role: "assistant", content };
}

/**
 * 工具入参在历史上是 JSON 字符串；转成 SDK 需要的对象。
 *
 * 解析失败时给空对象而不是抛错：这意味着模型的输出被截断（例如
 * 达到 max tokens），让请求继续发出去、由模型自己修正，
 * 比直接让整个回合失败更有恢复力。
 */
function parseToolInput(inputText: string): unknown {
  const trimmed = inputText.trim();
  if (!trimmed) return {};
  try {
    return JSON.parse(trimmed);
  } catch {
    return {};
  }
}

function flattenText(content: ChatMessage["content"]): string {
  if (typeof content === "string") return content;
  return content
    .filter((part): part is { type: "text"; text: string } => part.type === "text")
    .map((part) => part.text)
    .join("");
}
