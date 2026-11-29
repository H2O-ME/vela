import ipaddr from "ipaddr.js";
import type { AgentTool } from "../tool.js";
import { parseArgs, requireString } from "./input.js";

/**
 * WebFetch 工具（对齐 ZCode `core/src/tool/handlers/webfetch*.ts`）。
 *
 * 与 ZCode 的逐条对应：
 * - URL 校验/重定向许可（webfetch-url.ts）：长度上限、协议、凭据、http→https
 *   升级、公网主机检查、同主机（www 抹平）+ 同协议端口才自动跟随；
 * - egress guard（webfetch-egress-guard.ts）：URL 字面量层面的本地/私网目标
 *   阻断（localhost、私网/回环/基准网段 IPv4、special-use IPv6、NAT64 还原），
 *   不做 DNS preflight（ZCode 因 1s 内解析不了导致公网 URL 先失败而移除）；
 * - 内容抽取（webfetch-content.ts）：text-like MIME 检查 + html→markdown 正则
 *   管线 + HTML 实体解码，逐字移植；
 * - 缓存（webfetch-cache.ts）：15 分钟 TTL、50MB 容量上限、LRU 淘汰；
 * - 终态输出（webfetch.ts formatRedirect/HttpError）：跨主机重定向与 HTTP 错误
 *   以文本结果返回给模型，让它带着新 URL 再次调用。
 *
 * 偏离（ZCode 有对应实现，Vela 明确不同）：ZCode 用辅助小模型按 `prompt` 提炼
 * 页面内容；Vela 没有辅助模型基础设施，直接返回截断后的 markdown
 * （100k 字符护栏，同 ZCode truncateContentForModel），因此入参不含 prompt。
 * 上下文护栏由会话压缩兜底。
 */

export const WEBFETCH_TOOL_NAME = "WebFetch";
const DEFAULT_WEBFETCH_TIMEOUT_MS = 60_000;
const MAX_WEBFETCH_URL_CHARS = 2_000;
const MAX_WEBFETCH_RESPONSE_BYTES = 10 * 1024 * 1024;
const MAX_MODEL_INPUT_CHARS = 100_000;
const CACHE_TTL_MS = 15 * 60 * 1000;
const CACHE_MAX_BYTES = 50 * 1024 * 1024;
const MAX_REDIRECTS = 10;

const WEBFETCH_USER_AGENT = "Vela-WebFetch/0.1";

type WebFetchErrorCode = keyof typeof WEBFETCH_ERROR_CODE_MAP;

const WEBFETCH_ERROR_CODE_MAP = {
  InvalidUrl: "webfetch_invalid_url",
  UnsupportedProtocol: "webfetch_unsupported_protocol",
  CredentialsInUrl: "webfetch_credentials_in_url",
  UnsafeRedirect: "webfetch_unsafe_redirect",
  EgressBlocked: "webfetch_egress_blocked",
  TooManyRedirects: "webfetch_too_many_redirects",
  ResponseTooLarge: "webfetch_response_too_large",
  FetchFailed: "webfetch_fetch_failed",
} as const;

function webFetchError(
  code: WebFetchErrorCode,
  message: string,
  cause?: unknown,
): Error {
  // 与 ZCode webfetchError 同职责：错误码随错误实例走，runtime 与日志才能
  // 按码分类，而不是对着 message 字符串反推。
  const error = new Error(message) as Error & { code?: string };
  error.name = "WebFetchError";
  error.code = WEBFETCH_ERROR_CODE_MAP[code];
  if (cause !== undefined) {
    (error as Error & { cause?: unknown }).cause = cause;
  }
  return error;
}

// ---------------------------------------------------------------------------
// URL 校验（webfetch-url.ts）
// ---------------------------------------------------------------------------

function normalizeWebFetchUrl(value: string): URL {
  if (value.length > MAX_WEBFETCH_URL_CHARS) {
    throw webFetchError("InvalidUrl", "URL is too long");
  }

  let url: URL;
  try {
    url = new URL(value.trim());
  } catch (error) {
    throw webFetchError("InvalidUrl", `Invalid URL: ${value}`, error);
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw webFetchError(
      "UnsupportedProtocol",
      "WebFetch only supports http and https URLs",
    );
  }

  if (url.username || url.password) {
    throw webFetchError(
      "CredentialsInUrl",
      "WebFetch URLs must not include credentials",
    );
  }

  // provider-visible 约定：模型传入的 HTTP URL 升级成 HTTPS 后再出站请求。
  if (url.protocol === "http:") {
    url.protocol = "https:";
  }

  assertPublicHost(url);
  return url;
}

function assertPublicHost(url: URL): void {
  const hostname = normalizeHostname(url.hostname);
  if (hostname.length === 0) {
    throw webFetchError("InvalidUrl", "URL must include a hostname");
  }

  if (isWebFetchIpLiteral(hostname)) {
    return; // IP 字面量的公网检查在 egress guard 里贴近每次真实 GET 做。
  }

  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local")
  ) {
    throw webFetchError("InvalidUrl", "WebFetch requires a public hostname");
  }

  if (hostname.split(".").length < 2) {
    // 单段主机名（如 http://intranet/）在桌面场景没有公网语义，按 ZCode 拒绝。
    throw webFetchError("InvalidUrl", "Invalid URL");
  }
}

function resolveRedirectUrl(location: string, currentUrl: URL): URL {
  try {
    return new URL(location, currentUrl);
  } catch (error) {
    throw webFetchError(
      "UnsafeRedirect",
      `Redirect Location is not a valid URL: ${location}`,
      error,
    );
  }
}

function isPermittedRedirect(from: URL, to: URL): boolean {
  if (to.username || to.password) {
    return false;
  }
  if (
    from.protocol !== to.protocol ||
    effectivePort(from) !== effectivePort(to)
  ) {
    return false;
  }
  return sameHostModuloWww(from.hostname, to.hostname);
}

function redactUrlCredentials(url: URL): string {
  const clone = new URL(url);
  clone.username = "";
  clone.password = "";
  return clone.toString();
}

function effectivePort(url: URL): string {
  if (url.port) return url.port;
  return url.protocol === "https:" ? "443" : "80";
}

function sameHostModuloWww(left: string, right: string): boolean {
  return stripWww(left) === stripWww(right);
}

function stripWww(hostname: string): string {
  return hostname.toLowerCase().replace(/^www\./, "");
}

// ---------------------------------------------------------------------------
// Egress guard（webfetch-egress-guard.ts，ipaddr.js 与 ZCode 同库同版本）
// ---------------------------------------------------------------------------

const IPV4_BENCHMARK_NETWORK = ipaddr.parseCIDR("198.18.0.0/15") as [
  ipaddr.IPv4,
  number,
];
const SPECIAL_USE_IPV6_NETWORKS: Array<[ipaddr.IPv6, number]> = [
  ipaddr.parseCIDR("64:ff9b:1::/48") as [ipaddr.IPv6, number],
  ipaddr.parseCIDR("100::/64") as [ipaddr.IPv6, number],
  ipaddr.parseCIDR("2001:2::/48") as [ipaddr.IPv6, number],
  ipaddr.parseCIDR("2001:10::/28") as [ipaddr.IPv6, number],
  ipaddr.parseCIDR("2001:20::/28") as [ipaddr.IPv6, number],
];
const DNS64_WELL_KNOWN_PREFIX = [
  0x00, 0x64, 0xff, 0x9b, 0, 0, 0, 0, 0, 0, 0, 0,
];

function assertWebFetchLiteralEgress(url: URL): void {
  const hostname = normalizeHostname(url.hostname);

  if (hostname === "localhost" || hostname.endsWith(".localhost")) {
    throw webFetchError(
      "EgressBlocked",
      "WebFetch cannot access private or local hostnames",
    );
  }

  // 只阻断 URL 字面量层面的本地/私网目标；普通域名不做本地 DNS 解析
  // （ZCode：DNS preflight 在部分网络下 1s 内无法完成，公网 URL 会先失败）。
  if (!isIpLiteral(hostname)) return;
  if (isPublicIpAddress(hostname)) return;
  throw webFetchError(
    "EgressBlocked",
    "WebFetch cannot access private or local IP addresses",
  );
}

function normalizeHostname(hostname: string): string {
  const trimmed = hostname.trim().toLowerCase();
  const withoutBrackets =
    trimmed.startsWith("[") && trimmed.endsWith("]")
      ? trimmed.slice(1, -1)
      : trimmed;
  return withoutBrackets.endsWith(".")
    ? withoutBrackets.slice(0, -1)
    : withoutBrackets;
}

function isWebFetchIpLiteral(hostname: string): boolean {
  return isIpLiteral(normalizeHostname(hostname));
}

function isIpLiteral(hostname: string): boolean {
  return ipaddr.isValid(hostname);
}

function isPublicIpAddress(address: string): boolean {
  const parsed = parseIpAddress(address);
  if (!parsed) return false;

  const effectiveAddress = unwrapIpv6CarrierAddress(parsed) ?? parsed;
  // ipaddr.js 的 kind() 返回 string，不是判别式；照 ZCode 用类型谓词收窄。
  if (isIpv4Address(effectiveAddress)) return isPublicIpv4(effectiveAddress);
  if (isIpv6Address(effectiveAddress)) return isPublicIpv6(effectiveAddress);
  return false;
}

function isIpv4Address(
  address: ipaddr.IPv4 | ipaddr.IPv6,
): address is ipaddr.IPv4 {
  return address.kind() === "ipv4";
}

function isIpv6Address(
  address: ipaddr.IPv4 | ipaddr.IPv6,
): address is ipaddr.IPv6 {
  return address.kind() === "ipv6";
}

function parseIpAddress(
  address: string,
): ipaddr.IPv4 | ipaddr.IPv6 | undefined {
  try {
    return ipaddr.parse(normalizeHostname(address));
  } catch {
    return undefined;
  }
}

function unwrapIpv6CarrierAddress(
  address: ipaddr.IPv4 | ipaddr.IPv6,
): ipaddr.IPv4 | undefined {
  if (!isIpv6Address(address)) return undefined;
  if (address.isIPv4MappedAddress()) return address.toIPv4Address();

  // NAT64/DNS64 的 well-known prefix 会把 IPv4 私网地址编码成 IPv6；
  // 必须先还原低 32 位 IPv4 再套用同一套 public egress policy。
  const bytes = address.toByteArray();
  if (bytes.length !== 16) return undefined;
  if (!DNS64_WELL_KNOWN_PREFIX.every((byte, index) => bytes[index] === byte))
    return undefined;
  return ipaddr.fromByteArray(bytes.slice(12)) as ipaddr.IPv4;
}

function isPublicIpv4(address: ipaddr.IPv4): boolean {
  if (address.match(IPV4_BENCHMARK_NETWORK)) return false;
  return address.range() === "unicast";
}

function isPublicIpv6(address: ipaddr.IPv6): boolean {
  // ipaddr.js 会把部分 special-use IPv6 前缀归类为 unicast；
  // public egress 边界需要显式排除这些非普通公网目标的地址段。
  if (SPECIAL_USE_IPV6_NETWORKS.some((network) => address.match(network)))
    return false;
  return address.range() === "unicast";
}

// ---------------------------------------------------------------------------
// 缓存（webfetch-cache.ts）
// ---------------------------------------------------------------------------

interface CacheEntry {
  content: string;
  contentType: string;
  bytes: number;
  sizeBytes: number;
  status: number;
  statusText: string;
  finalUrl: string;
  expiresAt: number;
}

const fetchCache = new Map<string, CacheEntry>();
let cacheBytes = 0;

export function clearWebFetchCacheForTests(): void {
  fetchCache.clear();
  cacheBytes = 0;
}

function getWebFetchCache(key: string): CacheEntry | undefined {
  const entry = fetchCache.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    fetchCache.delete(key);
    cacheBytes -= entry.sizeBytes;
    return undefined;
  }
  // 触碰即前移：LRU。
  fetchCache.delete(key);
  fetchCache.set(key, entry);
  return entry;
}

function putWebFetchCache(
  key: string,
  value: Omit<CacheEntry, "expiresAt">,
): void {
  if (value.sizeBytes > CACHE_MAX_BYTES) return;

  const previous = fetchCache.get(key);
  if (previous) {
    cacheBytes -= previous.sizeBytes;
  }

  fetchCache.set(key, { ...value, expiresAt: Date.now() + CACHE_TTL_MS });
  cacheBytes += value.sizeBytes;
  pruneCache();
}

function pruneCache(): void {
  const now = Date.now();
  for (const [key, entry] of fetchCache) {
    if (entry.expiresAt > now) continue;
    fetchCache.delete(key);
    cacheBytes -= entry.sizeBytes;
  }

  for (const [key, entry] of fetchCache) {
    if (cacheBytes <= CACHE_MAX_BYTES) break;
    fetchCache.delete(key);
    cacheBytes -= entry.sizeBytes;
  }
}

// ---------------------------------------------------------------------------
// 内容抽取（webfetch-content.ts）
// ---------------------------------------------------------------------------

function extractReadableContent(body: Uint8Array, contentType: string): string {
  const mime = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!isTextLikeMime(mime)) {
    throw webFetchError(
      "FetchFailed",
      `Unsupported WebFetch content type: ${mime || "unknown"}`,
    );
  }

  const text = new TextDecoder().decode(body);
  if (
    mime === "text/html" ||
    mime === "application/xhtml+xml" ||
    contentType.includes("html")
  ) {
    return htmlToMarkdown(text);
  }
  return text.trim();
}

function truncateContentForModel(content: string): {
  content: string;
  truncated: boolean;
} {
  if (content.length <= MAX_MODEL_INPUT_CHARS) {
    return { content, truncated: false };
  }

  const suffix = "\n\n[WebFetch content truncated before prompt processing]";
  const maxBodyChars = Math.max(0, MAX_MODEL_INPUT_CHARS - suffix.length);
  return {
    content: `${content.slice(0, maxBodyChars)}${suffix}`,
    truncated: true,
  };
}

function htmlToMarkdown(html: string): string {
  let content = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[\s\S]*?<\/style>/gi, "")
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, "");

  content = content
    .replace(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi, "\n# $1\n")
    .replace(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi, "\n## $1\n")
    .replace(/<h3\b[^>]*>([\s\S]*?)<\/h3>/gi, "\n### $1\n")
    .replace(/<h4\b[^>]*>([\s\S]*?)<\/h4>/gi, "\n#### $1\n")
    .replace(/<h5\b[^>]*>([\s\S]*?)<\/h5>/gi, "\n##### $1\n")
    .replace(/<h6\b[^>]*>([\s\S]*?)<\/h6>/gi, "\n###### $1\n")
    .replace(
      /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
      "[$2]($1)",
    )
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, "\n- $1")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(
      /<\/(?:p|div|section|article|header|footer|tr|table|ul|ol)>/gi,
      "\n",
    )
    .replace(/<[^>]+>/g, "");

  return decodeHtmlEntities(content)
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter(
      (line, index, lines) => line.length > 0 || lines[index - 1]?.length !== 0,
    )
    .join("\n")
    .trim();
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_match, decimal: string) =>
      String.fromCodePoint(Number.parseInt(decimal, 10)),
    );
}

function isTextLikeMime(mime: string): boolean {
  if (mime.length === 0) return true;
  return (
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime === "application/xml" ||
    mime === "application/xhtml+xml" ||
    mime === "application/javascript" ||
    mime === "application/x-javascript" ||
    mime.endsWith("+json") ||
    mime.endsWith("+xml")
  );
}

// ---------------------------------------------------------------------------
// 网络层（webfetch-network.ts；ZCode 走 httpClientPort，Vela 用全局 fetch）
// ---------------------------------------------------------------------------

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
): Promise<FetchedContent | TerminalResult> {
  const redirects: Array<{ from: string; to: string; status: number }> = [];
  let currentUrl = url;

  for (
    let redirectCount = 0;
    redirectCount <= MAX_REDIRECTS;
    redirectCount += 1
  ) {
    await assertWebFetchLiteralEgress(currentUrl);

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
        ]),
      });
    } catch (error) {
      // Node/undici 的顶层网络错误常只有 "fetch failed"，把最底层 cause 的
      // message 和 code 暴露出来（ZCode formatWebFetchRequestError 同职责），
      // 否则连接重置、DNS、代理等问题在工具结果里不可区分。
      throw webFetchError("FetchFailed", formatRequestError(error), error);
    }

    if (!isRedirectStatus(response.status)) {
      return await toFetchedContent(response, currentUrl);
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
    redirects.push({
      from: currentUrl.toString(),
      to: redactUrlCredentials(nextUrl),
      status: response.status,
    });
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
  async invoke(args) {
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

    const fetched = await fetchAndExtractContent(normalizedUrl);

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
