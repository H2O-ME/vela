/** WebFetch 错误码（照 ZCode `tool/handlers/webfetch-errors.ts`）。 */
export const WEBFETCH_ERROR_CODE_MAP = {
  InvalidUrl: "webfetch_invalid_url",
  UnsupportedProtocol: "webfetch_unsupported_protocol",
  CredentialsInUrl: "webfetch_credentials_in_url",
  UnsafeRedirect: "webfetch_unsafe_redirect",
  EgressBlocked: "webfetch_egress_blocked",
  TooManyRedirects: "webfetch_too_many_redirects",
  ResponseTooLarge: "webfetch_response_too_large",
  FetchFailed: "webfetch_fetch_failed",
} as const;

export type WebFetchErrorCode = keyof typeof WEBFETCH_ERROR_CODE_MAP;

export function webFetchError(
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
