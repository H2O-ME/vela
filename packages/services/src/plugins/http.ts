import {
  PluginZipDownloadError,
  throwIfAborted,
} from "./source-errors.js";

/**
 * HTTP 手写重定向下载（manifest JSON 与 zip 共用骨架）。
 *
 * 为什么不直接用 fetch 的 redirect:"follow"：跨 origin 跳转时必须剥掉
 * 自定义 header（防凭据被 CDN 带走），follow 模式做不到这一点；
 * 且两类下载都要字节数闸（manifest 10 MB / zip 200 MB），
 * 需要在落盘前拦住超限响应。重定向上限 5 次与 ZCode 同。
 */

export const MARKETPLACE_JSON_MAX_BYTES = 10 * 1024 * 1024;
export const MARKETPLACE_JSON_TIMEOUT_MS = 180_000;
const MARKETPLACE_JSON_MAX_REDIRECTS = 5;
const ZIP_DOWNLOAD_MAX_BYTES = 200 * 1024 * 1024;
const ZIP_MAX_REDIRECTS = 5;
const ZIP_DOWNLOAD_TIMEOUT_MS = 180_000;

export type FetchFn = typeof fetch;

interface HttpGetResult {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: Buffer;
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

async function httpGetWithRedirects(input: {
  url: string;
  headers?: Record<string, string>;
  maxBytes: number;
  maxRedirects: number;
  timeoutMs: number;
  signal?: AbortSignal;
  fetchFn: FetchFn;
}): Promise<HttpGetResult> {
  let currentUrl = input.url;
  let currentHeaders = input.headers;
  for (let redirectCount = 0; redirectCount <= input.maxRedirects; redirectCount += 1) {
    throwIfAborted(input.signal);
    const response = await input.fetchFn(currentUrl, {
      headers: currentHeaders,
      method: "GET",
      redirect: "manual",
      signal: input.signal ?? AbortSignal.timeout(input.timeoutMs),
    });
    const headers: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    if (isRedirectStatus(response.status)) {
      const location = headers.location;
      if (!location) {
        throw new Error(`Plugin source redirect is missing Location header: ${currentUrl}`);
      }
      const redirectUrl = new URL(location, currentUrl);
      // 跨 origin 跳转时剥掉自定义 header，避免凭据被带到 CDN。
      if (redirectUrl.origin !== new URL(currentUrl).origin) {
        currentHeaders = undefined;
      }
      currentUrl = redirectUrl.toString();
      continue;
    }
    if (response.status < 200 || response.status >= 300) {
      throw new PluginZipDownloadError(
        `Failed to download plugin source: ${response.status} ${response.statusText}`,
        currentUrl,
        response.status,
      );
    }
    const declared = Number(response.headers.get("content-length") ?? "");
    if (Number.isFinite(declared) && declared > input.maxBytes) {
      throw new Error(`Plugin source download exceeds size limit: ${declared}/${input.maxBytes}`);
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength > input.maxBytes) {
      throw new Error(
        `Plugin source download exceeds size limit: ${buffer.byteLength}/${input.maxBytes}`,
      );
    }
    return { status: response.status, statusText: response.statusText, headers, body: buffer };
  }
  throw new Error(`Plugin source download exceeded redirect limit: ${input.url}`);
}

/** 拉取市场 manifest JSON（ZCode `requestMarketplaceJson`）。 */
export async function requestMarketplaceJson(
  url: string,
  headers?: Record<string, string>,
  signal?: AbortSignal,
  fetchFn: FetchFn = fetch,
): Promise<unknown> {
  const result = await httpGetWithRedirects({
    url,
    ...(headers ? { headers } : {}),
    maxBytes: MARKETPLACE_JSON_MAX_BYTES,
    maxRedirects: MARKETPLACE_JSON_MAX_REDIRECTS,
    timeoutMs: MARKETPLACE_JSON_TIMEOUT_MS,
    signal,
    fetchFn,
  });
  return JSON.parse(new TextDecoder().decode(result.body)) as unknown;
}

/** 下载 zip 字节（带大小闸与重定向纪律，sha256 校验由调用方做）。 */
export async function downloadZipBytes(input: {
  url: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  fetchFn: FetchFn;
}): Promise<Buffer> {
  const result = await httpGetWithRedirects({
    url: input.url,
    ...(input.headers ? { headers: input.headers } : {}),
    maxBytes: ZIP_DOWNLOAD_MAX_BYTES,
    maxRedirects: ZIP_MAX_REDIRECTS,
    timeoutMs: ZIP_DOWNLOAD_TIMEOUT_MS,
    signal: input.signal,
    fetchFn: input.fetchFn,
  });
  return result.body;
}

function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  return (
    normalized === "localhost" ||
    normalized === "::1" ||
    normalized === "[::1]" ||
    /^127(?:\.\d{1,3}){3}$/u.test(normalized)
  );
}

const ZIP_DENIED_HEADERS = new Set([
  "authorization",
  "cookie",
  "proxy-authorization",
  "set-cookie",
]);

export function validateZipDownloadUrl(value: string): void {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`Plugin zip source URL is invalid: ${value}`);
  }
  if (url.protocol === "https:") return;
  if (url.protocol === "http:" && isLoopbackHost(url.hostname)) return;
  throw new Error(`Plugin zip source URL must be HTTPS: ${value}`);
}

export function validateZipHeaders(headers?: Record<string, string>): void {
  if (!headers) return;
  for (const [key, value] of Object.entries(headers)) {
    if (ZIP_DENIED_HEADERS.has(key.toLowerCase())) {
      throw new Error(`Plugin zip source header is not allowed: ${key}`);
    }
    if (typeof value !== "string") {
      throw new Error(`Plugin zip source header must be a string: ${key}`);
    }
  }
}
