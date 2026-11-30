import { CACHE_MAX_BYTES, CACHE_TTL_MS } from "./webfetch-constants.js";

/**
 * 响应缓存（照 ZCode `tool/handlers/webfetch-cache.ts`）。
 *
 * 15 分钟 TTL / 50MB 容量 / 触碰即前移的 LRU。缓存的是**抽取后的原始内容**，
 * 截断护栏按次套用——否则第二次访问会拿到已经被截断（甚至带后缀）的文本。
 */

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

export type WebFetchCacheValue = Omit<CacheEntry, "expiresAt">;

const fetchCache = new Map<string, CacheEntry>();
let cacheBytes = 0;

export function clearWebFetchCacheForTests(): void {
  fetchCache.clear();
  cacheBytes = 0;
}

export function getWebFetchCache(key: string): WebFetchCacheValue | undefined {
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

export function putWebFetchCache(key: string, value: WebFetchCacheValue): void {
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
