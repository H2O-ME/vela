import type { McpServerConfig, McpServerTransportType } from "@vela/shared";
import { t } from "../../i18n/messages.js";

/**
 * MCP 服务器表单草稿（字段形状照 ZCode `mcpSettingsShared.ts`）。
 *
 * `timeoutMsText` 用字符串而非数字：输入框清空/中间态（如 "3"）不能被
 * 立即转成 undefined，否则用户还没输完就被静默吞掉。提交时统一校验，
 * 非法值直接报错而不是静默丢弃——ZCode `parseTimeoutMs()` 同职责。
 */
export interface ServerDraft {
  originalName: string | null;
  name: string;
  type: McpServerTransportType;
  command: string;
  argsText: string;
  cwd: string;
  url: string;
  envText: string;
  headersText: string;
  timeoutMsText: string;
  enabled: boolean;
}

export function emptyDraft(): ServerDraft {
  return {
    originalName: null,
    name: "",
    type: "stdio",
    command: "",
    argsText: "",
    cwd: "",
    url: "",
    envText: "",
    headersText: "",
    timeoutMsText: "",
    enabled: true,
  };
}

export function draftFromServer(
  name: string,
  config: McpServerConfig,
): ServerDraft {
  const common = {
    originalName: name,
    name,
    enabled: config.enabled !== false,
    // sse 传输走 legacy 协商，ZCode 表单也不暴露 timeoutMs；仍回填以便不丢字段。
    timeoutMsText:
      config.timeoutMs === undefined ? "" : String(config.timeoutMs),
  };
  if (config.type === "stdio") {
    return {
      ...common,
      type: "stdio",
      command: config.command,
      argsText: (config.args ?? []).join("\n"),
      cwd: config.cwd ?? "",
      url: "",
      envText: config.env ? JSON.stringify(config.env, null, 2) : "",
      headersText: "",
    };
  }
  return {
    ...common,
    type: config.type,
    command: "",
    argsText: "",
    cwd: "",
    url: config.url,
    envText: "",
    headersText: config.headers ? JSON.stringify(config.headers, null, 2) : "",
  };
}

function parseObjectField(
  text: string,
  label: string,
): Record<string, string> | undefined {
  const trimmed = text.trim();
  if (trimmed.length === 0) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error(`${label}: ${t("mcpSettings.invalidJson")}`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${label}: ${t("mcpSettings.invalidJson")}`);
  }
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value !== "string") {
      throw new Error(`${label}: ${t("mcpSettings.invalidJson")}`);
    }
    result[key] = value;
  }
  return result;
}

/** 照 ZCode `parseTimeoutMs`：留空省略，非法值抛错，正整数才写入配置。 */
function parseTimeoutMs(text: string): number | undefined {
  const trimmed = text.trim();
  if (trimmed.length === 0) return undefined;
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(t("mcpSettings.invalidTimeoutMs"));
  }
  return value;
}

export function buildConfig(draft: ServerDraft): McpServerConfig {
  const timeoutMs = parseTimeoutMs(draft.timeoutMsText);
  if (draft.type === "stdio") {
    const args = draft.argsText
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    const env = parseObjectField(draft.envText, t("mcpSettings.env"));
    const cwd = draft.cwd.trim();
    return {
      type: "stdio",
      command: draft.command.trim(),
      ...(args.length > 0 ? { args } : {}),
      ...(cwd.length > 0 ? { cwd } : {}),
      ...(env ? { env } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(draft.enabled ? {} : { enabled: false }),
    };
  }
  const headers = parseObjectField(draft.headersText, t("mcpSettings.headers"));
  return {
    type: draft.type,
    url: draft.url.trim(),
    ...(headers ? { headers } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(draft.enabled ? {} : { enabled: false }),
  };
}
