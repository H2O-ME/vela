import { FileProviderSecrets, type ProviderSecrets } from "./provider-credentials.js";
import type { AppPaths } from "./app-paths.js";
import type { DatabaseSync } from "node:sqlite";
import { Emitter, type Event } from "@vela/rpc";
import {
  catalogCapabilities,
  contextWindowSource,
  effectiveModel,
  resolveCatalogEntry,
  type ModelCatalogEntry,
  nowMs,
  providerModelSchema,
  type ProviderChange,
  type ProviderModel,
  type ProviderView,
} from "@vela/shared";
import { readRow, readRows, transaction } from "./sqlite-util.js";

/**
 * Provider 配置仓储 + 密钥加密。
 *
 * 密钥处理原则（与 ZCode 的 credential 层一致）：
 * - 明文密钥只在 Host 进程内存中出现，用于构造当次请求。
 * - 落盘的是 AES-256-GCM 密文；密钥由应用数据目录中的随机材料派生。
 * - 协议层仅报告密钥的可用状态。
 *
 * 加密密钥来源：现阶段用应用级 secret 文件（权限 0600，位于 userData 下）。
 * 这不能防御"攻击者已能读取用户数据目录"的场景——那种情况下任何本地加密都可破。
 * 它防的是"数据库被单独备份/上传后密钥泄漏"。要做到更强，应接入系统密钥链
 * （Windows DPAPI / macOS Keychain），这也是后续必须补的一环。
 */

export { SecretBox } from "./provider-credentials.js";

export interface ProviderConfigRecord {
  id: string;
  name: string;
  kind: string;
  baseUrl: string | null;
  models: ProviderModel[];
  enabled: boolean;
  isBuiltin: boolean;
}


/** settings KV 中首选模型的键（见 readPreferredModel）。 */
const PREFERRED_MODEL_SETTING_KEY = "preferredModel";

export class ProviderRepository {
  // Provider 视图的实时源（ZCode `useModelProviders` 的 onDidChange 双通道）。
  private readonly changes = new Emitter<ProviderChange>();
  readonly onDidChange: Event<ProviderChange> = (listener) =>
    this.changes.event(listener);

  constructor(
    private readonly sqlite: DatabaseSync,
    private readonly secretBox: ProviderSecrets,
  ) {}

  static open(sqlite: DatabaseSync, paths: AppPaths): ProviderRepository {
    const legacyRows = readRows<{ api_key_cipher: string }>(sqlite,
      "SELECT api_key_cipher FROM providers WHERE api_key_cipher IS NOT NULL AND api_key_cipher NOT LIKE 'recovery:%'");
    return new ProviderRepository(sqlite, new FileProviderSecrets(paths, legacyRows.map(row => row.api_key_cipher)));
  }

  listViews(): ProviderView[] {
    const rows = readRows<ProviderRow>(
      this.sqlite,
      "SELECT * FROM providers ORDER BY position ASC, name ASC",
    );
    return rows.map(row => this.view(row));
  }

  private readonly byModel = new Map<string, ModelCatalogEntry[]>();

  /** 目录只参与视图解析，不把推荐写回用户的配置。 */
  applyCatalog(entries: ModelCatalogEntry[]): void {
    this.byModel.clear();
    for (const entry of entries) {
      const key = entry.modelId.toLowerCase();
      const group = this.byModel.get(key) ?? [];
      group.push(entry);
      this.byModel.set(key, group);
    }
    for (const provider of this.listViews()) this.changes.fire({ kind: "upserted", provider });
  }

  private withCatalog(provider: { id: string; name: string; kind: string }, model: ProviderModel): ProviderModel {
    const catalog = resolveCatalogEntry({
      catalog: this.byModel.get(model.id.toLowerCase()) ?? [], modelId: model.id,
      providerId: provider.id, providerName: provider.name,
      providerKind: provider.kind === "openai-compatible" ? null : provider.kind,
    });
    const recommendation = catalogCapabilities(catalog);
    return recommendation ? { ...model, catalog: recommendation } : model;
  }

  private view(row: ProviderRow): ProviderView {
    const view = toView(row);
    view.models = view.models.map((model) => this.withCatalog(view, model));
    if (row.api_key_cipher !== null) {
      try {
        this.secretBox.decrypt(row.api_key_cipher);
      } catch {
        view.hasApiKey = false;
        view.apiKeyUnavailable = true;
      }
    }
    return view;
  }

  /** 仅在构造模型请求时调用；返回值不得经协议层下发。 */
  readSecret(providerId: string): string | null {
    const row = readRow<{ api_key_cipher: string | null }>(
      this.sqlite,
      "SELECT api_key_cipher FROM providers WHERE id = ?",
      providerId,
    );
    if (!row?.api_key_cipher) return null;
    return this.secretBox.decrypt(row.api_key_cipher);
  }

  resolveConfig(
    providerId: string,
    modelId?: string,
  ): { baseUrl: string | null; apiKey: string | null; kind: string } | null {
    const row = readRow<{
      base_url: string | null;
      kind: string;
      api_key_cipher: string | null;
      models: string;
    }>(
      this.sqlite,
      "SELECT base_url, kind, api_key_cipher, models FROM providers WHERE id = ? AND enabled = 1",
      providerId,
    );
    if (!row) return null;
    if (modelId !== undefined && !parseModels(row.models).some((m) => m.id === modelId && m.enabled)) {
      throw new Error("provider.model-unavailable");
    }

    return {
      baseUrl: row.base_url,
      kind: row.kind,
      apiKey: row.api_key_cipher
        ? this.secretBox.decrypt(row.api_key_cipher)
        : null,
    };
  }

  resolveModelLimits(providerId: string, modelId: string) {
    const row = readRow<ProviderRow>(this.sqlite, "SELECT * FROM providers WHERE id = ?", providerId);
    const model = row && parseModels(row.models).find((entry) => entry.id === modelId);
    if (!row || !model) return null;
    const source = this.withCatalog(row, model);
    const { contextWindow, maxOutputTokens } = effectiveModel(source);
    return { contextWindow, maxOutputTokens, windowSource: contextWindowSource(source) };
  }

  /** 查询模型元数据（contextWindow 供自动压缩阈值使用）；不存在时返回 null。 */
  findModel(providerId: string, modelId: string): ProviderModel | null {
    const row = readRow<ProviderRow>(this.sqlite, "SELECT * FROM providers WHERE id = ?", providerId);
    if (!row) return null;
    const model = parseModels(row.models).find((entry) => entry.id === modelId);
    return model ? effectiveModel(this.withCatalog(row, model)) : null;
  }

  /** 每次写入有自己的版本，即使同一毫秒内删除并重建也能识别旧请求。 */
  private readonly versions = new Map<string, number>();
  version(id: string): number { return this.versions.get(id) ?? 0; }

  upsert(input: {
    id?: string;
    name: string;
    kind: string;
    baseUrl?: string | null;
    apiKey?: string;
    models?: ProviderModel[];
    enabled?: boolean;
  }): ProviderView {
    const now = nowMs();
    // 未指定 id 时用名字派生，但**不能**和已有 id 撞车：
    // 曾经 "OpenAI" 与 "openai" 都派生出同一个 id，第二次保存静默覆盖了
    // 第一个 Provider 的配置与密钥。撞名时追加序号，保持两个入口相互独立。
    const id = input.id ?? this.uniqueProviderId(slugify(input.name));
    const existing = readRow<ProviderRow>(
      this.sqlite,
      "SELECT * FROM providers WHERE id = ?",
      id,
    );

    // 空字符串表示"保留现有密钥"：UI 不会回传密钥，因此不能把空值当成清除。
    // 目录属于共享缓存，不能复制到单个供应商配置中。
    const models = (input.models ?? (existing ? parseModels(existing.models) : []))
      .map(({ catalog: _catalog, ...model }) => model);
    const cipher =
      input.apiKey === undefined || input.apiKey === ""
        ? (existing?.api_key_cipher ?? null)
        : this.secretBox.encrypt(input.apiKey);

    if (existing) {
      this.sqlite
        .prepare(
          "UPDATE providers SET name = ?, kind = ?, base_url = ?, api_key_cipher = ?, models = ?, enabled = ?, updated_at = ? WHERE id = ?",
        )
        .run(
          input.name,
          input.kind,
          // 缺省字段才是"保留原值"；显式 null 表示清空，回退到官方默认地址。
          input.baseUrl === undefined ? existing.base_url : input.baseUrl,
          cipher,
          JSON.stringify(models),
          (input.enabled ?? existing.enabled === 1) ? 1 : 0,
          now,
          id,
        );
    } else {
      this.sqlite
        .prepare(
          "INSERT INTO providers (id, name, kind, base_url, api_key_cipher, models, enabled, is_builtin, position, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        )
        .run(
          id,
          input.name,
          input.kind,
          input.baseUrl ?? null,
          cipher,
          JSON.stringify(models),
          (input.enabled ?? true) ? 1 : 0,
          0,
          this.nextPosition(),
          now,
          now,
        );
    }

    const saved = readRow<ProviderRow>(
      this.sqlite,
      "SELECT * FROM providers WHERE id = ?",
      id,
    );
    if (!saved) throw new Error("provider.persist-failed");
    this.versions.set(id, this.version(id) + 1);
    const view = this.view(saved);
    this.changes.fire({ kind: "upserted", provider: view });
    return view;
  }

  remove(providerId: string): void {
    this.sqlite.prepare("DELETE FROM providers WHERE id = ?").run(providerId);
    this.versions.set(providerId, this.version(providerId) + 1);
    this.changes.fire({ kind: "removed", providerId });
  }

  /**
   * 首选模型（向导验证后记住的偏好，审计 A2）。
   *
   * 落 `settings` KV 表（键 `preferredModel`，值 JSON）：多窗口共享、清浏览器
   * 数据不丢、与 Host 侧 Provider 配置同源。读取侧必须 schema 校验，坏值按缺席处理。
   */
  readPreferredModel(): string | null {
    const row = readRow<{ value: string }>(
      this.sqlite,
      "SELECT value FROM settings WHERE key = ?",
      PREFERRED_MODEL_SETTING_KEY,
    );
    return row?.value ?? null;
  }

  /** 写入首选模型 JSON。`null` = 清除偏好（回到首个可用模型兜底）。 */
  writePreferredModel(value: string | null): void {
    if (value === null) {
      this.sqlite
        .prepare("DELETE FROM settings WHERE key = ?")
        .run(PREFERRED_MODEL_SETTING_KEY);
      return;
    }
    this.sqlite
      .prepare(
        "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
      )
      .run(PREFERRED_MODEL_SETTING_KEY, value, nowMs());
  }

  isEmpty(): boolean {
    const row = readRow<{ total: number }>(
      this.sqlite,
      "SELECT COUNT(*) AS total FROM providers",
    );
    return (row?.total ?? 0) === 0;
  }

  seedDefaults(
    presets: readonly {
      id: string;
      name: string;
      kind: string;
      baseUrl: string | null;
      models: Array<Omit<ProviderModel, "enabled"> & { enabled?: boolean }>;
    }[],
  ): void {
    if (!this.isEmpty()) return;
    // 单事务包裹（ZCode `transaction()` 同语义）：中途失败整体回滚，
    // 不留下"只注册了一半预置 Provider"的半初始化状态。
    transaction(this.sqlite, () => {
      let position = 0;
      for (const preset of presets) {
        // 预置清单不必写 `enabled`；落盘时补齐为 true，读取侧 schema 仍能兼容旧数据。
        const models = preset.models.map((model) => ({
          ...model,
          enabled: model.enabled ?? true,
        }));
        this.sqlite
          .prepare(
            "INSERT INTO providers (id, name, kind, base_url, api_key_cipher, models, enabled, is_builtin, position, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
          )
          .run(
            preset.id,
            preset.name,
            preset.kind,
            preset.baseUrl,
            null, // 预置项不带密钥：未配置前 hasApiKey=false，UI 会提示用户填写。
            JSON.stringify(models),
            1,
            1,
            position,
            nowMs(),
            nowMs(),
          );
        position += 1;
      }
    });
  }

  private nextPosition(): number {
    const row = readRow<{ max_position: number }>(
      this.sqlite,
      "SELECT COALESCE(MAX(position), -1) AS max_position FROM providers",
    );
    return (row?.max_position ?? -1) + 1;
  }

  private uniqueProviderId(base: string): string {
    let candidate = base;
    let suffix = 2;
    while (
      readRow<{ id: string }>(
        this.sqlite,
        "SELECT id FROM providers WHERE id = ?",
        candidate,
      )
    ) {
      candidate = base + "-" + String(suffix);
      suffix += 1;
    }
    return candidate;
  }
}

interface ProviderRow {
  id: string;
  name: string;
  kind: string;
  base_url: string | null;
  api_key_cipher: string | null;
  models: string;
  enabled: number;
  is_builtin: number;
  position: number;
  created_at: number;
  updated_at: number;
}

function toView(row: ProviderRow): ProviderView {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind as ProviderView["kind"],
    baseUrl: row.base_url,
    hasApiKey: row.api_key_cipher !== null,
    models: parseModels(row.models),
    enabled: row.enabled === 1,
    isBuiltin: row.is_builtin === 1,
  };
}

/** 损坏/不认识的行退回空列表：单个 Provider 配置坏了不该让整个列表 500。 */
function parseModels(raw: string): ProviderModel[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    // 用 schema 解析而不是直接 cast：旧 JSON 没有 `enabled`，由 default 补成 true；
    // 形状不完整的条目丢弃，避免把 `undefined` 带进 UI 的开关。
    return parsed.flatMap((item) => {
      const result = providerModelSchema.safeParse(item);
      return result.success ? [result.data] : [];
    });
  } catch {
    return [];
  }
}

function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.length > 0 ? slug : "provider";
}
