/**
 * 模型 Provider 抽象。
 *
 * 只暴露"流式对话 + 工具调用"这一件事，不泄漏任何一家 SDK 的类型。
 * 这样接入新的 Provider 不需要改动 Agent loop，也不需要改动 UI；
 * Agent loop 只认这里的 Message/ToolSchema，与具体厂商无关。
 *
 * 对齐 ZCode `packages/provider` 的做法：Provider 与 Agent Runtime 解耦，
 * 凭证由调用方按执行注入，Provider 实例不持有全局密钥状态。
 */

export interface ToolSchema {
  name: string;
  description: string;
  /** JSON Schema（draft-07 子集）；各 Provider 自行转换成其 API 需要的形状。 */
  inputSchema: Record<string, unknown>;
}

export interface TextPart {
  type: "text";
  text: string;
}

/**
 * 用户消息里的图片输入（多模态）。
 *
 * 与 ZCode 的 `FileUIPart` 对齐的部分：真正发给模型的是"媒体类型 + 字节"，
 * 而不是路径——Host 在写行时已把附件落盘，水合时读回 base64。
 * 不含 data URL 前缀：provider 适配层负责拼装成各 SDK 需要的形态。
 */
export interface ImagePart {
  type: "image";
  mediaType: string;
  dataBase64: string;
}

export interface ToolCallPart {
  type: "toolCall";
  toolCallId: string;
  toolName: string;
  /** 累计的 JSON 文本；流式期间可能不完整，结束时才保证可解析。 */
  inputText: string;
}

export type ContentPart = TextPart | ToolCallPart | ImagePart;

export interface ChatMessage {
  role: "user" | "assistant" | "tool";
  content: ContentPart[] | string;
  /** role=tool 时必填，用于把结果匹配回发起调用。 */
  toolCallId?: string;
  toolName?: string;
  /**
   * role=tool 时标记失败结果。
   *
   * 照 ZCode `isErrorForToolResult` → provider 侧映射为 `error-text`：
   * 模型需要能区分"工具成功但输出难看"与"工具失败"，只靠 JSON 文本猜不可靠。
   */
  isError?: boolean;
}

export type StreamEvent =
  | { type: "text.delta"; text: string }
  | { type: "reasoning.delta"; text: string }
  | { type: "toolCall.start"; toolCallId: string; toolName: string }
  | { type: "toolCall.delta"; toolCallId: string; inputTextDelta: string }
  /**
   * SDK 校验/修复后的最终入参。
   *
   * 不能只靠 `toolCall.delta` 的文本拼接：部分 Provider 只给最终 tool-call
   * 对象而不给增量，或由 SDK 修复了截断的 JSON。照 ZCode：
   * 以最终 `tool-call` chunk 的 input 为准，不从增量文本反推。
   */
  | { type: "toolCall.input"; toolCallId: string; input: unknown }
  | { type: "toolCall.end"; toolCallId: string }
  | { type: "usage"; inputTokens: number | null; outputTokens: number | null }
  | {
      type: "finish";
      reason: "stop" | "toolUse" | "length" | "error" | "content-filter";
    };

export interface StreamChatParams {
  messages: ChatMessage[];
  tools: ToolSchema[];
  systemPrompt: string;
  signal: AbortSignal;
  /**
   * 本次请求的输出 token 上限（可选）。
   *
   * 用途：压缩摘要必须按模型上下文窗口的比例放大输出上限——固定 8K 会让
   * 1M 窗口的会话在摘要阶段被 length 截断（ZCode 注释明确记录过这个 bug）。
   * 普通对话不传，沿用 provider/模型默认值。
   */
  maxTokens?: number;
}

export interface ModelProvider {
  readonly id: string;
  readonly modelId: string;
  streamChat(params: StreamChatParams): AsyncIterable<StreamEvent>;
}

/**
 * Provider 工厂：按需为一次执行创建实例。
 *
 * 之所以不在启动时构造好实例：密钥可以在运行中被用户更新，
 * 且不同会话可能选不同模型；把"取密钥 + 建客户端"收进工厂，
 * 才能保证每次执行都拿到当次生效的凭证。
 */
export interface ProviderFactory {
  create(input: {
    providerId: string;
    modelId: string;
    baseUrl: string | null;
    apiKey: string | null;
    kind: string;
  }): ModelProvider;
}
