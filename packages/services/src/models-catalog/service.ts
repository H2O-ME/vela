import { readFile, rename, writeFile, rm } from "node:fs/promises";
import { modelCatalogEntrySchema } from "@vela/shared";
import { createServiceLogger } from "../service-logger.js";
import type {
  ModelCatalogEntry,
  ModelsCatalogState,
} from "@vela/shared";
import type { IModelsCatalogService } from "./contract.js";

/**
 * 模型能力目录服务（Vela 特有，ZCode 对应 Registry 的 optionSpecs 视图）。
 *
 * 数据源是固定的 models.dev api.json（用户提供）：只接受 https + 固定 host，
 * 不拼任何外部输入进 URL（符合项目的 egress 约束）。拉取结果精简后缓存到
 * `<userData>/models-catalog.json`，TTL 24h；网络失败时读旧缓存降级为
 * unavailable + 缓存内容（有缓存）或 unavailable + 空表（无缓存），绝不阻塞
 * 会话发送——目录只是能力补全，不是会话可用性的前置条件。
 */

const CATALOG_URL = "https://models.dev/api.json?type=all";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15_000;

const logger = createServiceLogger("vela-models-catalog");

interface CachedCatalog {
  fetchedAt: number;
  entries: ModelCatalogEntry[];
}

/** 校验 URL：仅 https + 固定 host（防御性，URL 本身是常量）。 */
function assertCatalogUrl(url: string): void {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:") throw new Error("catalog url must be https");
  if (parsed.hostname !== "models.dev") throw new Error("catalog host mismatch");
}

/** 把 api.json 精简成 UI 需要的字段；type=effort 的 values 即推理档位候选。 */
export function parseCatalog(raw: string): ModelCatalogEntry[] {
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("catalog root must be an object");
  }
  const result: ModelCatalogEntry[] = [];
  for (const [providerId, provider] of Object.entries(parsed)) {
    if (typeof provider !== "object" || provider === null) continue;
    const models = (provider as { models?: unknown }).models;
    if (typeof models !== "object" || models === null || Array.isArray(models)) continue;
    for (const [modelId, model] of Object.entries(models)) {
      if (typeof model !== "object" || model === null) continue;
      const record = model as Record<string, unknown>;
      const options = Array.isArray(record.reasoning_options)
        ? (record.reasoning_options as Array<Record<string, unknown>>)
        : [];
      const effort = options.find((option) => option.type === "effort");
      const reasoningLevels = Array.isArray(effort?.values)
        ? (effort.values as unknown[])
            .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
        : undefined;
      const limit = record.limit as { context?: unknown; output?: unknown } | undefined;
      const context = limit?.context;
      const output = limit?.output;
      result.push({
        providerId,
        modelId,
        name: typeof record.name === "string" ? record.name : modelId,
        ...(typeof record.description === "string"
          ? { description: record.description }
          : {}),
        ...(reasoningLevels && reasoningLevels.length > 0 ? { reasoningLevels } : {}),
        ...(typeof context === "number" && context > 0
          ? { contextWindow: context }
          : {}),
        ...(typeof output === "number" && output > 0
          ? { maxOutputTokens: output }
          : {}),
      });
    }
  }
  return result;
}

export interface ModelsCatalogOptions {
  cacheFilePath: string;
  /** 注入 fetch 便于测试；缺省用全局 fetch。 */
  fetchFn?: typeof fetch;
  onLoaded?(entries: ModelCatalogEntry[]): void;
}

export function createModelsCatalogService(
  options: ModelsCatalogOptions,
): IModelsCatalogService & { restoreCache(): Promise<unknown> } {
  let memory: CachedCatalog | null = null;
  let inFlight: Promise<ModelsCatalogState> | null = null;

  async function readCache(): Promise<CachedCatalog | null> {
    if (memory) return memory;
    try {
      const raw = await readFile(options.cacheFilePath, "utf8");
      const parsed = JSON.parse(raw) as CachedCatalog;
      if (
        typeof parsed.fetchedAt === "number" &&
        Array.isArray(parsed.entries)
      ) {
        const entries = modelCatalogEntrySchema.array().parse(parsed.entries);
        memory = { fetchedAt: parsed.fetchedAt, entries };
        options.onLoaded?.(entries);
        return memory;
      }
    } catch {
      // 缓存缺失/损坏都当没有，走拉取。
    }
    return null;
  }

  async function fetchCatalog(): Promise<ModelsCatalogState> {
    assertCatalogUrl(CATALOG_URL);
    const doFetch = options.fetchFn ?? fetch;
    const response = await doFetch(CATALOG_URL, {
      redirect: "error",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`catalog fetch failed: ${response.status}`);
    const entries = modelCatalogEntrySchema.array().parse(parseCatalog(await response.text()));
    if (!entries.length) throw new Error("catalog empty");
    const cached: CachedCatalog = { fetchedAt: Date.now(), entries };
    memory = cached;
    options.onLoaded?.(entries);
    const temp = `${options.cacheFilePath}.${process.pid}.tmp`;
    try {
      await writeFile(temp, JSON.stringify(cached), "utf8");
      await rename(temp, options.cacheFilePath);
    } catch (error) {
      await rm(temp, { force: true }).catch(() => undefined);
      logger.warn("failed to cache models catalog", { error: String(error) });
    }
    return { status: "ready", fetchedAt: cached.fetchedAt, entries };
  }

  async function load(force: boolean): Promise<ModelsCatalogState> {
    // 单飞：并发调用共享同一次拉取。
    if (inFlight) return inFlight;
    inFlight = (async () => {
      const cached = await readCache();
      const fresh = cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS;
      if (fresh && !force) {
        return { status: "ready", fetchedAt: cached.fetchedAt, entries: cached.entries };
      }
      try {
        return await fetchCatalog();
      } catch (error) {
        logger.warn("models catalog unavailable", { error: String(error) });
        if (cached) {
          return { status: "unavailable", fetchedAt: cached.fetchedAt, entries: cached.entries };
        }
        return { status: "unavailable", fetchedAt: null, entries: [] };
      }
    })();
    try {
      return await inFlight;
    } finally {
      inFlight = null;
    }
  }

  return {
    restoreCache: readCache,
    list: () => load(false),
    refresh: () => load(true),
  };
}
