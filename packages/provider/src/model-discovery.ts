import { checkEndpointUrl, type ModelCapabilities, type ProviderDiscoveryResult } from "@vela/shared";
import { modelBaseUrl } from "./providers.js";

export interface DiscoveredModel { id: string; name: string; capabilities: ModelCapabilities }

function positive(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function parseModel(raw: unknown): DiscoveredModel | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const id = typeof record.id === "string" ? record.id.trim() : "";
  if (!id || id.length > 512) return null;
  const label = record.display_name ?? record.name;
  const limit = record.limit as Record<string, unknown> | undefined;
  const context = positive(record.context_window) ?? positive(record.context_length) ?? positive(limit?.context);
  const output = positive(record.max_output_tokens) ?? positive(limit?.output);
  const levels = record.supported_reasoning_efforts ?? record.reasoning_levels;
  const capabilities: ModelCapabilities = {};
  if (context) capabilities.contextWindow = context;
  if (output) capabilities.maxOutputTokens = output;
  if (Array.isArray(levels) && levels.every((item) => typeof item === "string" && item.trim())) {
    capabilities.thoughtLevels = [...new Set(levels.map((item: string) => item.trim()))];
  }
  return { id, name: typeof label === "string" && label.trim() ? label.trim().slice(0, 512) : id, capabilities };
}

/** 分页只接受游标，不跟随响应中的外部地址。整次同步共用截止时间。 */
export async function discoverProviderModels(input: {
  baseUrl: string | null; kind: string; apiKey: string;
}, request: typeof fetch = fetch): Promise<{ status: ProviderDiscoveryResult["status"]; models: DiscoveredModel[] }> {
  const checked = checkEndpointUrl(modelBaseUrl(input.kind, input.baseUrl));
  if (!checked.ok || !checked.url || /[?#]/.test(checked.url.href)) return { status: "unsupported", models: [] };
  const url = checked.url;
  url.pathname = url.pathname.replace(/\/+$/, "") + "/models";
  const anthropic = input.kind === "anthropic";
  const headers: Record<string, string> = anthropic
    ? { "x-api-key": input.apiKey, "anthropic-version": "2023-06-01" }
    : { authorization: `Bearer ${input.apiKey}` };
  const models = new Map<string, DiscoveredModel>();
  const cursors = new Set<string>();
  const signal = AbortSignal.timeout(15_000);
  try {
    for (let page = 0; page < 50; page++) {
      const response = await request(url.href, { headers, signal, redirect: "error" });
      if (!response.ok) {
        const status = [401, 403].includes(response.status) ? "authentication"
          : [404, 405, 501].includes(response.status) ? "unsupported" : "unavailable";
        return { status, models: [] };
      }
      const result = await response.json() as { data?: unknown; has_more?: boolean; last_id?: string; next_cursor?: string };
      if (!Array.isArray(result?.data)) return { status: "unsupported", models: [] };
      for (const item of result.data) {
        const model = parseModel(item);
        if (model && !models.has(model.id)) models.set(model.id, model);
      }
      if (!result.has_more && !result.next_cursor) {
        return { status: models.size ? "ready" : "empty", models: [...models.values()] };
      }
      const cursor = result.next_cursor || result.last_id || result.data.at(-1)?.id;
      if (typeof cursor !== "string" || !cursor || cursors.has(cursor)) break;
      cursors.add(cursor);
      url.searchParams.set(anthropic ? "after_id" : result.next_cursor ? "cursor" : "after", cursor);
    }
    return { status: "unavailable", models: [] };
  } catch {
    return { status: signal.aborted ? "timeout" : "unavailable", models: [] };
  }
}
