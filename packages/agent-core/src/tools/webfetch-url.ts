import ipaddr from "ipaddr.js";
import { MAX_WEBFETCH_URL_CHARS } from "./webfetch-constants.js";
import { webFetchError } from "./webfetch-errors.js";

/**
 * URL 校验与重定向许可（照 ZCode `tool/handlers/webfetch-url.ts`）。
 *
 * 全部是纯函数：入参 URL 字符串 / URL 对象，出参与判定都不依赖网络。
 * egress guard 需要 `normalizeHostname`，因此也放在本文件导出。
 */

export function normalizeWebFetchUrl(value: string): URL {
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

export function resolveRedirectUrl(location: string, currentUrl: URL): URL {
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

export function isPermittedRedirect(from: URL, to: URL): boolean {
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

export function redactUrlCredentials(url: URL): string {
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

export function normalizeHostname(hostname: string): string {
  const trimmed = hostname.trim().toLowerCase();
  const withoutBrackets =
    trimmed.startsWith("[") && trimmed.endsWith("]")
      ? trimmed.slice(1, -1)
      : trimmed;
  return withoutBrackets.endsWith(".")
    ? withoutBrackets.slice(0, -1)
    : withoutBrackets;
}

export function isWebFetchIpLiteral(hostname: string): boolean {
  return isIpLiteral(normalizeHostname(hostname));
}

export function isIpLiteral(hostname: string): boolean {
  return ipaddr.isValid(hostname);
}
