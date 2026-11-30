import type { AgentTool } from "../tool.js";
import { parseArgs, requireString } from "./input.js";
import {
  DEFAULT_WEBFETCH_TIMEOUT_MS,
  MAX_REDIRECTS,
  MAX_WEBFETCH_RESPONSE_BYTES,
  WEBFETCH_TOOL_NAME,
  WEBFETCH_USER_AGENT,
} from "./webfetch-constants.js";
import { webFetchError } from "./webfetch-errors.js";
import {
  isPermittedRedirect,
  normalizeWebFetchUrl,
  redactUrlCredentials,
  resolveRedirectUrl,
} from "./webfetch-url.js";
import { assertWebFetchLiteralEgress } from "./webfetch-egress-guard.js";
import {
  extractReadableContent,
  truncateContentForModel,
} from "./webfetch-content.js";
import {
  clearWebFetchCacheForTests,
  getWebFetchCache,
  putWebFetchCache,
} from "./webfetch-cache.js";

/**
 * WebFetch 工具（对齐 ZCode `core/src/tool/handlers/webfetch*.ts`）。
 *
 * 文件切分与 ZCode 同构（便于逐条对照）：
 * - `webfetch-constants.ts`：超时 / 上限 / 缓存容量；
 * - `webfetch-errors.ts`：错误码与错误构造；
 * - `webfetch-url.ts`：URL 校验、重定向许可、主机名规范化；
 * - `webfetch-egress-guard.ts`：URL 字面量层面的私网/回环/NAT64 阻断；
 * - `webfetch-content.ts`：text-like MIME + html→markdown + 截断护栏；
 * - `webfetch-cache.ts`：15 分钟 TTL / 50MB LRU；
 * - 本文件：网络循环（重定向跟随）与工具本体。
 *
 * 偏离（ZCode 有对应实现，Vela 明确不同）：ZCode 用辅助小模型按 `prompt` 提炼
 * 页面内容；Vela 没有辅助模型基础设施，直接返回截断后的 markdown
 * （100k 字符护栏，同 ZCode truncateContentForModel），因此入参不含 prompt。
 * 上下文护栏由会话压缩兜底。
 */

export { WEBFETCH_TOOL_NAME, clearWebFetchCacheForTests };

interface FetchedContent {
  kind: "content";
  content: string;
  contentType: string;
  bytes: number;
  sizeBytes: number;
  status: number;
  statusText: string;
  finalUrl: string;
}

type TerminalResult =
  | {
      kind: "redirect";
      originalUrl: string;
      redirectUrl: string;
      status: number;
      statusText: string;
    }
  | {
      kind: "http_error";
      status: number;
      statusText: string;
      retryAfter?: string;
    };

async function fetchAndExtractContent(
  url: URL,
  signal?: AbortSignal,
): Promise<FetchedContent | TerminalResult> {
  let currentUrl = url;

  for (
    let redirectCount = 0;
    redirectCount <= MAX_REDIRECTS;
    redirectCount += 1
  ) {
    // 每一跳都先看用户是否已停止：重定向链可能很长，不能等到下一跳才响应。
    signal?.throwIfAborted();
    assertWebFetchLiteralEgress(currentUrl);

    let response: Response;
    try {
      response = await fetch(currentUrl, {
        method: "GET",
        headers: {
          "User-Agent": WEBFETCH_USER_AGENT,
          Accept: "text/markdown, text/html, */*",
        },
        redirect: "manual",
        signal: AbortSignal.any([
          AbortSignal.timeout(DEFAULT_WEBFETCH_TIMEOUT_MS),
          ...(signal ? [signal] : []),
        ]),
      });
    } catch (error) {
      // 用户中止不算抓取失败：直接向上抛，由执行器翻成 cancelled
      // （ZCode `isAbortFailure` 同判定，不重试也不可能给出终态文本）。
      if (signal?.aborted) throw error;
      // Node/undici 的顶层网络错误常只有 "fetch failed"，把最底层 cause 的
      // message 和 code 暴露出来（ZCode formatWebFetchRequestError 同职责），
      // 否则连接重置、DNS、代理等问题在工具结果里不可区分。
      throw webFetchError("FetchFailed", formatRequestError(error), error);
    }

    if (!isRedirectStatus(response.status)) {
      return await toFetchedContent(response, currentUrl, signal);
    }

    const location = response.headers.get("location");
    if (typeof location !== "string" || location.trim() === "") {
      return {
        kind: "http_error",
        status: response.status,
        statusText: response.statusText,
      };
    }

    const nextUrl = resolveRedirectUrl(location, currentUrl);
    if (!isPermittedRedirect(currentUrl, nextUrl)) {
      // 跨主机/协议/端口/带凭据的重定向不自动跟随：把目标 URL 返还给模型
      // （ZCode formatRedirectOutput 同语义，模型显式决定是否继续）。
      return {
        kind: "redirect",
        originalUrl: currentUrl.toString(),
        redirectUrl: redactUrlCredentials(nextUrl),
        status: response.status,
        statusText: response.statusText,
      };
    }
    currentUrl = nextUrl;
  }

  throw webFetchError(
    "TooManyRedirects",
    "WebFetch exceeded the safe redirect limit",
  );
}

async function toFetchedContent(
  response: Response,
  currentUrl: URL,
  signal?: AbortSignal,
): Promise<FetchedContent | TerminalResult> {
  if (response.status < 200 || response.status >= 300) {
    const retryAfter = response.headers.get("retry-after") ?? undefined;
    return {
      kind: "http_error",
      status: response.status,
      statusText: response.statusText,
      ...(retryAfter !== undefined && /^[0-9]{1,6}$/u.test(retryAfter)
        ? { retryAfter }
        : {}),
    };
  }

  const contentType = response.headers.get("content-type") ?? "";
  // ZCode 在 http client 端口上按 maxResponseBytes 收口；fetch 这里先看
  // content-length，再在读完后校验实际字节数（流式计数是它的下一步优化）。
  const declaredLength = Number(response.headers.get("content-length") ?? "");
  if (
    Number.isFinite(declaredLength) &&
    declaredLength > MAX_WEBFETCH_RESPONSE_BYTES
  ) {
    throw webFetchError(
      "ResponseTooLarge",
      "WebFetch response exceeded the size limit",
    );
  }

  const buffer = new Uint8Array(await response.arrayBuffer());
  // 大响应体读取耗时不可忽略：读完后补查一次，用户在中途点停止也要立刻生效。
  signal?.throwIfAborted();
  if (buffer.byteLength > MAX_WEBFETCH_RESPONSE_BYTES) {
    throw webFetchError(
      "ResponseTooLarge",
      "WebFetch response exceeded the size limit",
    );
  }

  const content = extractReadableContent(buffer, contentType);
  return {
    kind: "content",
    content,
    contentType,
    bytes: buffer.byteLength,
    sizeBytes: Buffer.byteLength(content, "utf8"),
    status: response.status,
    statusText: response.statusText,
    finalUrl: currentUrl.toString(),
  };
}

function formatRequestError(error: unknown): string {
  const fallback =
    error instanceof Error ? error.message : "WebFetch request failed";
  const concreteCause = deepestCauseDetails(error);
  if (!concreteCause) return fallback;
  const fallbackWithCode = appendErrorCode(fallback, concreteCause.code);
  const message = concreteCause.message ?? fallback;
  if (message === fallback) return fallbackWithCode;
  return `${fallbackWithCode}: ${appendErrorCode(message, concreteCause.code)}`;
}

function deepestCauseDetails(
  error: unknown,
): { message?: string; code?: string } | undefined {
  const seen = new Set<unknown>();
  let current: unknown = error;
  let message: string | undefined;
  let code: string | undefined;

  while (current && !seen.has(current)) {
    seen.add(current);
    if (typeof current === "string" && current.trim()) {
      message = current.trim();
      break;
    }
    if (!(current instanceof Error)) break;

    if (current.message.trim()) {
      message = current.message.trim();
    }
    const causeCode = (current as { code?: unknown }).code;
    if (typeof causeCode === "string" && causeCode.trim())
      code = causeCode.trim();
    current = (current as Error & { cause?: unknown }).cause;
  }

  if (!message && !code) return undefined;
  return { code, message };
}

function appendErrorCode(message: string, code: string | undefined): string {
  if (!code || message.includes(code)) return message;
  return `${message} (${code})`;
}

function isRedirectStatus(status: number): boolean {
  return (
    status === 301 ||
    status === 302 ||
    status === 303 ||
    status === 307 ||
    status === 308
  );
}

// ---------------------------------------------------------------------------
// 工具本体
// ---------------------------------------------------------------------------

const WEBFETCH_DESCRIPTION = [
  "Fetches a URL and converts the page to markdown so you can read it directly.",
  "",
  "- Fails on authenticated/private URLs — use an authenticated MCP tool or `gh` for those instead.",
  "- Fails on localhost and other hostnames without a dot; for a local server, use curl via Bash.",
  "- HTTP is upgraded to HTTPS. Cross-host redirects are returned to you rather than followed; call again with the redirect URL.",
  "- Responses are cached for 15 minutes per URL.",
].join("\n");

const REDIRECT_RESULT_HEADER =
  "REDIRECT DETECTED: The URL redirects to a different host.";

const HTTP_ERROR_RESULT_HEADER =
  "The server returned HTTP {status} {statusText}.\n\nThe response body was not retrieved. If this URL requires authentication, use an authenticated tool (e.g. `gh` for GitHub, or an MCP-provided fetch tool) instead of WebFetch.";

export const webFetchTool: AgentTool = {
  name: WEBFETCH_TOOL_NAME,
  description: WEBFETCH_DESCRIPTION,
  // 出站网络请求按"执行类"对待：guarded 模式仍询问（ZCode needsApproval=true
  // 同判定）；"本会话始终允许"按 url 记规则（session-permission-options 已备）。
  sideEffect: "execute",
  concurrentSafe: true,
  needsApproval: true,
  inputSchema: {
    type: "object",
    properties: {
      url: {
        type: "string",
        description: "The URL to fetch content from",
      },
    },
    required: ["url"],
    additionalProperties: false,
  },
  async invoke(args, context) {
    const input = parseArgs(args);
    const url = requireString(input, "url");
    const normalizedUrl = normalizeWebFetchUrl(url);
    const cacheKey = url;
    const cached = getWebFetchCache(cacheKey);

    if (cached) {
      // 缓存的是抽取后的原始内容；护栏按次套用（ZCode 同：缓存存原文，
      // processFetchedContent 每次截断）。
      return { text: truncateContentForModel(cached.content).content };
    }

    // 请求必须感知用户停止：ZCode 把 abortSignal 一路传到 fetch
    // (`runner-stream.ts` 的 attemptAbortController)。Vela 之前只接超时信号，
    // 点停止后 WebFetch 仍会跑满 60 秒。`any` 让超时与中止共用一条拒绝路径。
    const fetched = await fetchAndExtractContent(normalizedUrl, context.signal);

    if (fetched.kind === "redirect") {
      return {
        text: [
          REDIRECT_RESULT_HEADER,
          "",
          `Original URL: ${fetched.originalUrl}`,
          `Redirect URL: ${fetched.redirectUrl}`,
          `Status: ${fetched.status} ${httpStatusText(fetched.status, fetched.statusText)}`,
          "",
          "To complete your request, I need to fetch content from the redirected URL. Please use WebFetch again with these parameters:",
          `- url: "${fetched.redirectUrl}"`,
        ].join("\n"),
      };
    }

    if (fetched.kind === "http_error") {
      const statusText = httpStatusText(fetched.status, fetched.statusText);
      const retryAfter = fetched.retryAfter
        ? `\nRetry-After: ${fetched.retryAfter}`
        : "";
      return {
        text:
          HTTP_ERROR_RESULT_HEADER.replace(
            "{status}",
            String(fetched.status),
          ).replace("{statusText}", statusText) + retryAfter,
      };
    }

    // 成功抽取后按 ZCode 缓存键（原始 URL）入缓存，正文以截断护栏下发。
    putWebFetchCache(cacheKey, {
      content: fetched.content,
      contentType: fetched.contentType,
      bytes: fetched.bytes,
      sizeBytes: fetched.sizeBytes,
      status: fetched.status,
      statusText: fetched.statusText,
      finalUrl: fetched.finalUrl,
    });
    return { text: truncateContentForModel(fetched.content).content };
  },
};

function httpStatusText(status: number, statusText: string): string {
  // ZCode 用 node:http 的 STATUS_CODES 兜底；fetch 的 response.statusText
  // 在 undici 下对标准状态码会填标准文案，空值回退 Unknown Status。
  void status;
  return statusText.trim() || "Unknown Status";
}
