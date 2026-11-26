import {
  toMcpToolName,
  type McpToolAnnotations,
  type McpToolCallResult,
  type McpToolDescriptor,
} from "@vela/shared";

/**
 * MCP 结果与描述符归一化。
 *
 * 从适配器主体拆出来的原因（对齐 ZCode `adapters/src/mcp/descriptor.ts`）：
 * 归一化是**纯函数**，不持有连接状态；把它和生命周期代码放在一个文件里，
 * 会让人误以为改归一化规则需要重启连接。拆开后适配器只关心 record 状态机。
 */

export interface McpSdkToolShape {
  name: string;
  description?: string;
  inputSchema?: unknown;
  annotations?: unknown;
}

/**
 * 把 SDK 的 tool 定义转成 Vela 的 descriptor。
 *
 * 模型可见名在这里一次算好（`descriptor.name`）：桥接层与 UI 都要用同一个值，
 * 各处现拼迟早因为净化规则差异而错位（ZCode 同样把 name 放在 descriptor 上）。
 */
export function normalizeToolDescriptor(
  serverName: string,
  tool: McpSdkToolShape,
  configTimeoutMs: number | undefined,
): McpToolDescriptor {
  const descriptor: McpToolDescriptor = {
    serverName,
    toolName: tool.name,
    inputSchema: asSchemaObject(tool.inputSchema),
    ...(tool.description ? { description: tool.description } : {}),
    ...(configTimeoutMs !== undefined ? { timeoutMs: configTimeoutMs } : {}),
  };

  const annotations = normalizeAnnotations(tool.annotations);
  if (annotations) descriptor.annotations = annotations;

  descriptor.name = toMcpToolName(descriptor);
  return descriptor;
}

/** 只保留协议定义的四个布尔注解；其它字段不透传，避免未来协议字段悄悄改变授权判断。 */
export function normalizeAnnotations(value: unknown): McpToolAnnotations | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const source = value as Record<string, unknown>;
  const annotations: McpToolAnnotations = {};
  if (source.readOnlyHint === true) annotations.readOnlyHint = true;
  if (source.destructiveHint === true) annotations.destructiveHint = true;
  if (source.idempotentHint === true) annotations.idempotentHint = true;
  if (source.openWorldHint === true) annotations.openWorldHint = true;
  return Object.keys(annotations).length > 0 ? annotations : undefined;
}

export function asSchemaObject(value: unknown): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  // 服务器没给 schema 时给一个"接受任意对象"的最小 schema：
  // 返回空 schema 会让部分 Provider 拒绝该工具，而工具本身可能是可用的。
  return { type: "object", properties: {}, additionalProperties: true };
}

export function asArgumentsObject(value: unknown): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

/**
 * 把 MCP 的 content block 数组压平成文本。
 *
 * 只取 text 块并把非文本块标注出来，而不是静默丢弃：
 * 模型需要知道"这里原本有一张图"，否则会误以为工具什么都没返回。
 *
 * 注意 ZCode 对 `isError` 的处理：不改写 content，只由模型内容格式化层加前缀。
 * 这里同样保留原文，错误语义由 `isError` 字段承担。
 */
export function normalizeToolCallResult(result: unknown): McpToolCallResult {
  const record = (result ?? {}) as Record<string, unknown>;
  const isError = record.isError === true;
  const content = record.content;

  const parts: string[] = [];
  if (Array.isArray(content)) {
    for (const block of content) {
      if (typeof block !== "object" || block === null) continue;
      const typed = block as Record<string, unknown>;
      if (typed.type === "text" && typeof typed.text === "string") {
        parts.push(typed.text);
        continue;
      }
      if (typed.type === "image") {
        parts.push(`[image omitted: ${String(typed.mimeType ?? "unknown type")}]`);
        continue;
      }
      if (typed.type === "resource") {
        const resource = typed.resource as Record<string, unknown> | undefined;
        if (typeof resource?.text === "string") parts.push(resource.text);
        else parts.push("[resource omitted: binary content]");
        continue;
      }
      parts.push(`[${String(typed.type ?? "unknown")} block omitted]`);
    }
  } else if (typeof content === "string") {
    parts.push(content);
  }

  // 部分服务器把结构化结果放在 structuredContent 里而不给 text。
  // 丢掉它等于让模型看不见工具的输出，因此退回到序列化。
  if (parts.length === 0 && record.structuredContent !== undefined) {
    parts.push(JSON.stringify(record.structuredContent, null, 2));
  }

  return { content: parts.join("\n"), isError };
}
