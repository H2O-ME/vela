/**
 * 出站 endpoint 的形态校验（Provider `baseUrl` 与 MCP `url` 共用）。
 *
 * 与 WebFetch 的 `normalizeWebFetchUrl` 不是同一套策略，刻意分开：
 *
 * - WebFetch 抓的是**模型给出的**任意 URL，属 SSRF 面，因此还要求公网主机名
 *   并在每次真实 GET 前做 egress guard。
 * - Provider `baseUrl` 与 MCP `url` 是**用户在自己机器的设置里填的** endpoint，
 *   不是不可信输入。Ollama（`http://localhost:11434`）、LM Studio、vLLM
 *   以及大量本地 MCP 服务器都跑在环回或私网地址上，按 WebFetch 的规则拒绝
 *   会直接废掉这些一等使用场景。
 *
 * 因此这里只做两条无争议的约束：
 * 1. 必须是 `http:` / `https:`——其它协议（`file:` / `ftp:` / `data:`）在
 *    这些字段上没有语义，交给下游 SDK 只会得到一句难以定位的运行时错误；
 * 2. 不允许把凭据写进 URL——密钥走 `apiKey` 字段（AES-256-GCM 加密存盘），
 *    写进 URL 会随日志、错误信息和 `status.error` 泄漏。
 *
 * 纯函数、不依赖 `node:*`：`@vela/shared` 必须浏览器安全。
 */

export type EndpointUrlError =
  | "empty"
  | "invalid"
  | "unsupported_protocol"
  | "credentials";

export interface EndpointUrlCheck {
  ok: boolean;
  error?: EndpointUrlError;
  /** 规范化后的 URL（仅 ok 时有值）。 */
  url?: URL;
}

/** 校验一个用户配置的 endpoint URL。`trim` 后再解析，允许前后空白。 */
export function checkEndpointUrl(value: string): EndpointUrlCheck {
  const trimmed = value.trim();
  if (trimmed.length === 0) return { ok: false, error: "empty" };

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, error: "invalid" };
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, error: "unsupported_protocol" };
  }
  if (url.username || url.password) {
    return { ok: false, error: "credentials" };
  }
  if (url.hostname.length === 0) return { ok: false, error: "invalid" };

  return { ok: true, url };
}

/**
 * zod 的 `superRefine` 便捷封装：把 `EndpointUrlCheck` 的错误码映射成
 * 用户能读的中文提示。文案与设置页其它校验保持同一措辞风格。
 */
export function endpointUrlErrorMessages(): Record<EndpointUrlError, string> {
  return {
    empty: "请填写地址",
    invalid: "地址格式不正确",
    unsupported_protocol: "地址必须以 http:// 或 https:// 开头",
    credentials: "请不要把账号密码写进地址，密钥请填在 API Key 字段",
  };
}
