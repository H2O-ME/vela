/**
 * WebFetch 常量（照 ZCode `tool/handlers/webfetch-constants.ts` 同文件切分）。
 *
 * 单独成文件的原因与 ZCode 相同：这些数值被 URL 校验、缓存、内容护栏三处共用，
 * 散落在主文件里改一个阈值要跨段搜索。UA 保持 Vela 自己的标识，不冒充 ZCode。
 */
export const WEBFETCH_TOOL_NAME = "WebFetch";
export const DEFAULT_WEBFETCH_TIMEOUT_MS = 60_000;
export const MAX_WEBFETCH_URL_CHARS = 2_000;
export const MAX_WEBFETCH_RESPONSE_BYTES = 10 * 1024 * 1024;
export const MAX_MODEL_INPUT_CHARS = 100_000;
export const CACHE_TTL_MS = 15 * 60 * 1000;
export const CACHE_MAX_BYTES = 50 * 1024 * 1024;
export const MAX_REDIRECTS = 10;

export const WEBFETCH_USER_AGENT = "Vela-WebFetch/0.1";
