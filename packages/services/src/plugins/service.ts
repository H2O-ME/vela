import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import type {
  PluginsMutationResult,
  PluginsOverviewResult,
  PluginsOverviewParams,
  PluginsInstallParams,
  PluginsUninstallParams,
  PluginsSetEnabledParams,
  PluginsAddMarketplaceParams,
  PluginsRemoveMarketplaceParams,
  PluginsUpdateMarketplaceParams,
} from "@vela/shared";
import { createServiceLogger } from "../service-logger.js";
import { claimMarketplaceAutoRefresh } from "./auto-refresh.js";
import type { IPluginsService } from "./contract.js";
import {
  ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
  isOfficialMarketplaceId,
  missingDefaultMarketplaces,
  parseMarketplaceSourceInput,
  sourceRecordFromInput,
  type MarketplaceSourceInput,
} from "./defaults.js";
import { cachePluginEntry, resolveDependencyClosure } from "./install.js";
import { buildOverview, loadManifestFor } from "./overview.js";
import {
  listEnabledPluginCommandRoots,
  listEnabledPluginProjections,
  type EnabledPluginCommandRoot,
  type EnabledPluginProjection,
} from "./projections.js";
import { buildPluginReferenceCatalog } from "./reference-catalog.js";
import {
  cleanupBestEffort,
  loadMarketplaceFromSource,
  toSourceDiagnostic,
} from "./sources.js";
import {
  activateDirectory,
  buildPluginId,
  getMarketplaceDir,
  getPluginDataDir,
  installedPluginPath,
  isDirectory,
  isFile,
  loadInstalledPlugins,
  loadKnownMarketplaces,
  parsePluginId,
  readMarketplaceSnapshotText,
  recordMarketplaceRefreshFailure,
  removeKnownMarketplace,
  resolvePluginStorePaths,
  saveInstalledPlugins,
  saveKnownMarketplaces,
  setPluginEnabledState,
  upsertKnownMarketplace,
  writeJsonToDir,
  type InstalledPluginRecord,
  type KnownMarketplaceRecord,
  type PluginStorePaths,
} from "./store.js";

/**
 * 插件市场服务（Host 侧状态所有者）。
 *
 * 移植 ZCode 分工：其桌面端 pluginsService 是退役壳，真实能力在 CLI
 * adapter 的 marketplace.ts + pluginManagementService。Vela 是单进程
 * Host 无 CLI 可往返，把 adapter 能力直接放进 Host 服务——分层不变
 * （contract → service → store/sources），只是部署形态不同。
 *
 * 行为纪律（与 ZCode 同）：
 * - **本地优先**：`getOverview` 只播种登记 + 读本地快照，绝不等网络；
 *   远程拉取只发生在手动刷新、进页官方自动刷新（10 分钟节流）、安装时
 *   缺快照定点拉取三处。旧实现让首个 overview 串行等三个源拉完，
 *   是「卡死加载」的根因；
 * - **播种先行**：`ensureDefaults` 补齐三项默认市场，只补缺失不覆盖；
 * - **官方 id 防冒用**：声明官方 id 时只有 trustedId 恰是该 id 的
 *   内部刷新能通过，用户侧新增或非官方市场改名冒充一律拒绝；
 * - **刷新失败保旧快照**：只在 known 记 `lastRefreshFailure`，官方
 *   Claude 市场的失败 UI 侧静默（ZCode 同规则，按 id 判）；
 * - **安装走依赖闭包**（install.ts）：跨市场默认阻断；快照与缓存经
 *   `activateDirectory` staging→rename→回滚，任一失败整批回滚；
 * - **启用默认开**：无记录 = 启用；显式关闭才写 false，手动开回来
 *   写 true 覆盖已有 false；
 * - **scope=user only（一期）**：workspace 显式拒绝，不静默降级；
 * - **运行时投影**：`listEnabledPluginProjections()` 给技能/命令/子代理
 *   发现供只读目录（projections.ts 与 host.ts 装配），不持有第二份队列；
 *   `getReferenceCatalog` 给 Composer 引用目录供只读投影（reference-catalog.ts）。
 */

const log = createServiceLogger("vela-plugins");

/** 安装定点拉取缺失快照的超时（对齐 ZCode 官方市场 30s 刷新上界）。 */
const SNAPSHOT_FILL_TIMEOUT_MS = 30_000;

export interface PluginsServiceOptions {
  /** 插件存储根（`<userData>/plugins`，见 app-paths）。 */
  pluginsDir: string;
  /** 启用态文件（`<userData>/plugins/config.json`）。 */
  cliConfigFile: string;
  /** 用户主目录（本地市场路径的 `~` 展开用；由 Host 注入，不读 process.env）。 */
  homeDirectory: string;
  /** 注入 fetch 便于测试；缺省用全局 fetch。 */
  fetchFn?: typeof fetch;
}

// 投影类型定义在 projections.ts；这里重导出供 host.ts / 测试单点引用。
export type { EnabledPluginCommandRoot, EnabledPluginProjection };

export function createPluginsService(
  options: PluginsServiceOptions,
): IPluginsService & {
  listEnabledPluginProjections(): Promise<EnabledPluginProjection[]>;
  /** 启用插件的命令根（供斜杠目录与运行时展开共用同一份发现结果）。 */
  listEnabledPluginCommandRoots(): Promise<EnabledPluginCommandRoot[]>;
  /** 诊断用：当前已知市场与安装记录的快照（不拉网）。 */
  readStoredState(): Promise<{
    marketplaces: KnownMarketplaceRecord[];
    installed: InstalledPluginRecord[];
  }>;
} {
  const paths: PluginStorePaths = resolvePluginStorePaths(options.pluginsDir);
  const storageRoot = paths.root;
  const fetchFn = options.fetchFn ?? fetch;
  // 并发写串行化（与 skills 的 writeQueue 同理由：读-改-写整份状态文件必须串行）。
  let writeQueue: Promise<void> = Promise.resolve();
  const enqueueWrite = <T>(run: () => Promise<T>): Promise<T> => {
    const queued = writeQueue.then(run, run);
    writeQueue = queued.then(
      () => undefined,
      () => undefined,
    );
    return queued;
  };

  /** 刷新失败统一收口：记 lastRefreshFailure + warn，调用方决定吞还是抛。 */
  async function recordRefreshFailure(
    record: KnownMarketplaceRecord,
    error: unknown,
    context: string,
  ): Promise<void> {
    const diagnostic = toSourceDiagnostic(error);
    await recordMarketplaceRefreshFailure(paths, record.id, {
      code: diagnostic.code,
      failedAt: new Date().toISOString(),
      message: diagnostic.message,
    }).catch(() => undefined);
    log.warn(context, { marketplace: record.id, error: diagnostic.message });
  }

  /**
   * 按记录刷新单个市场并落盘（自动刷新/安装定点拉取共用）：失败吞掉并记
   * lastRefreshFailure——自动路径不能因为一个源失败而让整页报错；
   * 安装路径在调用处检查快照是否出现，缺失时给出可读错误。
   * trustedId 传 record.id，走官方 id 声明守卫。
   */
  async function refreshMarketplaceBestEffort(
    record: KnownMarketplaceRecord,
    signal?: AbortSignal,
  ): Promise<void> {
    try {
      await persistMarketplace(record.source, record.id, signal);
    } catch (error) {
      if (signal?.aborted) {
        log.warn("marketplace snapshot fetch timed out, keeping known record", {
          marketplace: record.id,
        });
        return;
      }
      await recordRefreshFailure(
        record,
        error,
        "marketplace snapshot fetch failed, keeping known record",
      );
    }
  }

  /**
   * 默认市场播种：只补缺失 id 的登记记录，**不拉网**（local-first）。
   *
   * 旧实现播种即串行拉三个远程源，第一帧 overview 永远等最慢的源——
   * 「登记了 1 个插件却暂无可用」与「卡死加载」是同一根的两个症状。
   * 现在播种只落盘记录；快照由三条显式路径补齐：进页自动刷新（官方
   * 市场，10 分钟节流）、手动刷新、安装时定点拉取。已拉过的快照在
   * 冷启动立刻可读，进程重启零等待。
   */
  async function ensureDefaults(): Promise<KnownMarketplaceRecord[]> {
    const known = await loadKnownMarketplaces(paths);
    const missing = missingDefaultMarketplaces(known, new Date().toISOString());
    if (missing.length === 0) return known;
    const next = [...known, ...missing];
    await saveKnownMarketplaces(paths, next);
    return next;
  }

  /**
   * 进页自动刷新（照 ZCode `useEffect` + `claimMarketplaceAutoRefresh`）：
   * 只刷新 ZCode 官方市场（CDN 目录），10 分钟窗内只发起一次；发起即
   * 占位，失败后本窗内不重试。**不在写队列里跑，也不 await**——它与
   * 用户的安装/启停是独立时序，串行进 writeQueue 会把手动操作堵在
   * 后台刷新后面。persistMarketplace 本身是 staging→rename 原子激活，
   * 与队列内写入并发时各写各的目标目录，known 文件走 updateJsonObjectFile
   * 重读合并，不丢更新。
   */
  function kickOffOfficialAutoRefresh(known: KnownMarketplaceRecord[]): void {
    const official = known.find(
      (record) => record.id === ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
    );
    if (!official) return;
    if (!claimMarketplaceAutoRefresh(official.id, official.lastUpdated)) return;
    void refreshMarketplaceBestEffort(official).catch(() => undefined);
  }

  /**
   * 安装前确保目标市场有本地快照：缺快照时定点拉取这一个市场（带超时），
   * 其余市场不陪跑。拉完仍无快照由调用处给出可读错误。
   */
  async function ensureMarketplaceSnapshot(marketplaceId: string): Promise<void> {
    const text = await readMarketplaceSnapshotText(storageRoot, marketplaceId);
    if (text !== null) return;
    const known = await loadKnownMarketplaces(paths);
    const record = known.find((item) => item.id === marketplaceId);
    if (!record) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SNAPSHOT_FILL_TIMEOUT_MS);
    try {
      await refreshMarketplaceBestEffort(record, controller.signal);
    } finally {
      clearTimeout(timer);
    }
  }

  /** 官方市场 id 的声明守卫（与 ZCode addMarketplace 前三道检查同）。 */
  function assertMarketplaceDeclaration(
    manifestName: string,
    trustedId?: string,
  ): void {
    if (isOfficialMarketplaceId(manifestName) && manifestName !== trustedId) {
      throw new Error(
        `Cannot add a marketplace named "${manifestName}": that id is reserved for the official marketplace.`,
      );
    }
    if (
      trustedId === ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID &&
      manifestName !== ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID
    ) {
      throw new Error(
        `Official marketplace source must provide ${ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID}, received ${manifestName}`,
      );
    }
  }

  /** 拉取并落盘一个市场（add 与 refresh 共用；trustedId 只在内部刷新传入）。 */
  async function persistMarketplace(
    source: KnownMarketplaceRecord["source"],
    trustedId?: string,
    signal?: AbortSignal,
  ): Promise<KnownMarketplaceRecord> {
    const loaded = await loadMarketplaceFromSource(source, {
      fetchFn,
      ...(signal ? { signal } : {}),
    });
    try {
      assertMarketplaceDeclaration(loaded.manifest.name, trustedId);
      const manifestDir = getMarketplaceDir(storageRoot, loaded.manifest.name);
      const activation = await activateDirectory({
        targetPath: manifestDir,
        ...(loaded.sourceRoot ? { sourcePath: loaded.sourceRoot } : {}),
        prepare: async (stagedPath) => {
          await writeJsonToDir(stagedPath, "marketplace.json", loaded.manifest.raw);
        },
      });
      try {
        const now = new Date().toISOString();
        const existing = (await loadKnownMarketplaces(paths)).find(
          (item) => item.id === loaded.manifest.name,
        );
        const record: KnownMarketplaceRecord = {
          id: loaded.manifest.name,
          source,
          name: loaded.manifest.name,
          ...(loaded.manifest.description
            ? { description: loaded.manifest.description }
            : {}),
          addedAt: existing?.addedAt ?? now,
          lastUpdated: now,
          pluginCount: loaded.manifest.plugins.length,
        };
        await upsertKnownMarketplace(paths, record);
        await activation.finalize();
        return record;
      } catch (error) {
        await activation.rollback().catch(() => undefined);
        throw error;
      }
    } finally {
      await cleanupBestEffort(loaded.cleanup);
    }
  }

  /**
   * 本地总览：只播种登记 + 读本地快照/安装/启用态，绝不等网络。
   * 缺快照的市场仍出现在 marketplaces 里（pluginCount 为播种时的登记值、
   * lastUpdated 缺失），availablePlugins 里没有它的条目——UI 据此显示
   * 「目录尚未拉取」空态并提供刷新入口，而不是整页转圈等最慢的源。
   * 进入市场页的官方自动刷新在 getOverview 之后触发（见 kickOff），
   * 不阻塞本结果；UI 拿到首帧后自动刷新完成时由手动刷新/下次进入接续。
   */
  async function overviewNow(): Promise<PluginsOverviewResult> {
    const known = await ensureDefaults();
    return buildOverview({
      paths,
      storageRoot,
      cliConfigFile: options.cliConfigFile,
      known,
    });
  }

  async function mutationResult(): Promise<PluginsMutationResult> {
    return { overview: await overviewNow() };
  }

  function assertUserScope(scope: string | undefined): void {
    if (scope !== undefined && scope !== "user") {
      throw new Error(
        "workspace scope is not supported yet; install to user scope instead",
      );
    }
  }

  /** 用户输入的 source 串 → 规范记录（本地路径存在性在这里校验）。 */
  async function normalizeMarketplaceInput(
    input: string,
  ): Promise<KnownMarketplaceRecord["source"]> {
    const parsed: MarketplaceSourceInput = parseMarketplaceSourceInput(
      input,
      options.homeDirectory,
    );
    if (parsed.source === "directory") {
      const resolved = resolve(parsed.path);
      if (!(await isDirectory(resolved)) && !(await isFile(resolved))) {
        throw new Error(`Marketplace source path does not exist: ${resolved}`);
      }
      if (await isFile(resolved)) {
        if (!resolved.endsWith(".json")) {
          throw new Error(`Marketplace file must be a .json file: ${resolved}`);
        }
        return { source: "file", path: resolved };
      }
      return { source: "directory", path: resolved };
    }
    return sourceRecordFromInput(parsed);
  }

  const service: IPluginsService & {
    listEnabledPluginProjections(): Promise<EnabledPluginProjection[]>;
    listEnabledPluginCommandRoots(): Promise<EnabledPluginCommandRoot[]>;
    readStoredState(): Promise<{
      marketplaces: KnownMarketplaceRecord[];
      installed: InstalledPluginRecord[];
    }>;
  } = {
    async getOverview(params: PluginsOverviewParams) {
      void params.workspacePath;
      const known = await ensureDefaults();
      // 先算本地结果返回，后台再发起官方自动刷新（fire-and-forget）：
      // 本次结果可能不含刚刷新的目录，下次 getOverview 即可读到——
      // 与 ZCode「进页先渲染本地、自动刷新完成后由 store 重载」同节拍，
      // 但 Vela 的 mutation 返回值不走事件流，自动刷新结果靠下一次
      // 读取（手动刷新按钮/切页回来）呈现，不为它阻塞首帧。
      const overview = await buildOverview({
        paths,
        storageRoot,
        cliConfigFile: options.cliConfigFile,
        known,
      });
      kickOffOfficialAutoRefresh(known);
      return overview;
    },

    async getReferenceCatalog(params: PluginsOverviewParams) {
      void params.workspacePath;
      await ensureDefaults();
      return {
        plugins: await buildPluginReferenceCatalog({
          paths,
          storageRoot,
          cliConfigFile: options.cliConfigFile,
        }),
      };
    },

    async addMarketplace(params: PluginsAddMarketplaceParams) {
      return enqueueWrite(async () => {
        await ensureDefaults();
        const source = await normalizeMarketplaceInput(params.source);
        await persistMarketplace(source);
        return mutationResult();
      });
    },

    async removeMarketplace(params: PluginsRemoveMarketplaceParams) {
      return enqueueWrite(async () => {
        await ensureDefaults();
        await removeKnownMarketplace(paths, params.marketplace);
        // 删除市场快照目录（installed 记录先不动：插件本体在 cache 里，
        // 用户仍可在「已安装」看到并卸载；先删记录会让 cache 变孤儿数据）。
        await rm(getMarketplaceDir(storageRoot, params.marketplace), {
          force: true,
          recursive: true,
        }).catch(() => undefined);
        return mutationResult();
      });
    },

    async updateMarketplace(params: PluginsUpdateMarketplaceParams) {
      return enqueueWrite(async () => {
        const known = await ensureDefaults();
        const selected = params.marketplace
          ? known.filter((record) => record.id === params.marketplace)
          : known;
        if (params.marketplace && selected.length === 0) {
          throw new Error(`Marketplace not found: ${params.marketplace}`);
        }
        // 并发拉取：各市场的拉取/落盘互不依赖（各自 staging 目录 +
        // updateJsonObjectFile 重读合并 known），一个慢源不再让其余源
        // 的结果陪着它在队列最前排队。失败逐项吞掉记 lastRefreshFailure，
        // 旧快照保留（与单市场路径同纪律）。
        await Promise.all(
          selected.map(async (record) => {
            try {
              await persistMarketplace(record.source, record.id);
            } catch (error) {
              await recordRefreshFailure(
                record,
                error,
                "marketplace refresh failed, keeping snapshot",
              );
            }
          }),
        );
        return mutationResult();
      });
    },

    async installPlugin(params: PluginsInstallParams) {
      assertUserScope(params.scope);
      return enqueueWrite(async () => {
        await ensureDefaults();
        // 本地优先的另一半：目标市场没有快照时定点拉取它一个（带超时），
        // 而不是让用户在「暂无可用插件」空态里点不到任何东西——条目能出现在
        // 列表里说明快照已存在，这条路径只覆盖程序化安装/竞态窗口。
        await ensureMarketplaceSnapshot(params.marketplace);
        const manifest = await loadManifestFor(storageRoot, params.marketplace);
        if (!manifest) {
          throw new Error(`Marketplace not found: ${params.marketplace}`);
        }
        const entry = manifest.plugins.find(
          (plugin) => plugin.name === params.pluginName,
        );
        if (!entry) {
          throw new Error(
            `Plugin not found: ${buildPluginId(params.pluginName, params.marketplace)}`,
          );
        }
        const closure = await resolveDependencyClosure({
          storageRoot,
          allowCrossMarketplaces: new Set(
            manifest.allowCrossMarketplaceDependenciesOn ?? [],
          ),
          marketplace: params.marketplace,
          name: params.pluginName,
        });

        const existingRecords = await loadInstalledPlugins(paths);
        const existingById = new Map(
          existingRecords.map((record) => [record.id, record]),
        );
        const staged: Array<{
          record: InstalledPluginRecord;
          rollback: () => Promise<void>;
        }> = [];
        try {
          for (const pluginId of closure) {
            const { name, marketplace } = parsePluginId(pluginId);
            const pluginManifest = await loadManifestFor(storageRoot, marketplace);
            if (!pluginManifest) {
              throw new Error(`Marketplace not found: ${marketplace}`);
            }
            const pluginEntry = pluginManifest.plugins.find(
              (plugin) => plugin.name === name,
            );
            if (!pluginEntry) {
              throw new Error(`Plugin not found: ${pluginId}`);
            }
            const cached = await cachePluginEntry({
              storageRoot,
              entry: pluginEntry,
              marketplace,
              manifest: pluginManifest,
              scope: "user",
              existing: existingById,
              fetchFn,
            });
            staged.push(cached);
          }
          const nextById = new Map(existingById);
          for (const { record } of staged) nextById.set(record.id, record);
          await saveInstalledPlugins(paths, [...nextById.values()]);
        } catch (error) {
          for (const item of [...staged].reverse()) {
            await item.rollback().catch(() => undefined);
          }
          throw error;
        }
        log.info("plugin installed", {
          plugin: buildPluginId(params.pluginName, params.marketplace),
          closure: closure.length,
        });
        return mutationResult();
      });
    },

    async uninstallPlugin(params: PluginsUninstallParams) {
      assertUserScope(params.scope);
      return enqueueWrite(async () => {
        await ensureDefaults();
        const pluginId = buildPluginId(params.pluginName, params.marketplace);
        const records = await loadInstalledPlugins(paths);
        const index = records.findIndex((record) => record.id === pluginId);
        if (index < 0) {
          throw new Error(`Plugin not installed: ${pluginId}`);
        }
        const [removed] = records.splice(index, 1);
        await saveInstalledPlugins(paths, records);
        if (removed) {
          await rm(installedPluginPath(storageRoot, removed), {
            force: true,
            recursive: true,
          }).catch(() => undefined);
          await rm(getPluginDataDir(storageRoot, removed.id), {
            force: true,
            recursive: true,
          }).catch(() => undefined);
        }
        return mutationResult();
      });
    },

    async setPluginEnabled(params: PluginsSetEnabledParams) {
      assertUserScope(params.scope);
      return enqueueWrite(async () => {
        await ensureDefaults();
        const pluginId = buildPluginId(params.pluginName, params.marketplace);
        const records = await loadInstalledPlugins(paths);
        if (!records.some((record) => record.id === pluginId)) {
          throw new Error(`Plugin not installed: ${pluginId}`);
        }
        await setPluginEnabledState(
          options.cliConfigFile,
          pluginId,
          params.enabled,
        );
        return mutationResult();
      });
    },

    async listEnabledPluginProjections() {
      // 投影是会话热路径（技能/命令发现）：只补登记不拉网（ensureDefaults
      // 已 local-first），此处不再需要等待任何远程源。
      await ensureDefaults();
      return listEnabledPluginProjections({
        paths,
        storageRoot,
        cliConfigFile: options.cliConfigFile,
      });
    },

    async listEnabledPluginCommandRoots() {
      await ensureDefaults();
      return listEnabledPluginCommandRoots({
        paths,
        storageRoot,
        cliConfigFile: options.cliConfigFile,
      });
    },

    async readStoredState() {
      return {
        marketplaces: await loadKnownMarketplaces(paths),
        installed: await loadInstalledPlugins(paths),
      };
    },
  };

  return service;
}
