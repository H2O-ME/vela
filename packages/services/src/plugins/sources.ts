import { readFile, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { FetchFn } from "./http.js";
import { requestMarketplaceJson } from "./http.js";
import {
  parseManifestText,
  parseMarketplaceManifest,
  readMarketplaceManifestFromDir,
  isRecord,
  type PluginMarketplaceEntry,
  type PluginMarketplaceManifest,
} from "./manifest.js";
import {
  UnsupportedSourceError,
  cleanupBestEffort,
  throwIfAborted,
} from "./source-errors.js";
import { clonePluginSource, resolveRepositorySource } from "./git-source.js";
import { resolveHttpZipSource, type ResolvedSourceRoot } from "./zip.js";
import {
  getMarketplaceDir,
  isDirectory,
  resolveInside,
  type KnownMarketplaceRecord,
} from "./store.js";

/**
 * 市场源与插件源物化路由（移植 ZCode adapters 的 `loadMarketplaceFromSource` /
 * `resolvePluginSourceRoot`；下载与解压实现在 http.ts / zip.ts / git-source.ts）。
 *
 * 路由与 ZCode 一字同表：
 * - 市场：`url`（直链 manifest JSON，有界重定向 + 跨 origin 清 header）、
 *   `file`（本地 .json 文件）、`directory`（本地目录，找 manifest）、
 *   `github`（`owner/repo` 简写 → 公开 HTTPS 优先 zipball Archive）、
 *   `git`（https/ssh 全量 clone，公开 GitHub HTTPS 同样先 Archive）；
 *   `npm` / `hostPattern` / `pathPattern` 显式抛 unsupported（不静默降级）。
 * - 插件：相对路径字符串（市场快照目录内 `resolveInside`）、
 *   `{directory}`、`{github}`、`{git}`、`{url,type:"git"}`、`{git-subdir}`、
 *   `{url,type:"zip",sha256}`（必填校验）、`"filesystem"|"sea"` 内置缓存直定位；
 *   `npm`/`pip` 显式抛 unsupported。
 *
 * 注意插件条目的 github/git/url 源**不走 zipball**：与 ZCode 当前行为一致，
 * 插件源一律系统 Git clone（市场源才走 Archive 优先）。
 */

export interface LoadedMarketplace {
  manifest: PluginMarketplaceManifest;
  /** 源根目录（directory/github/git/file 四类有；url 无，落盘只写 manifest）。 */
  sourceRoot?: string;
  cleanup?: () => Promise<void>;
}

function findMarketplaceManifestPath(rootPath: string, explicitPath?: string): string | null {
  const candidates = [
    ...(explicitPath ? [explicitPath] : []),
    join(".claude-plugin", "marketplace.json"),
    "marketplace.json",
  ];
  for (const candidate of candidates) {
    const resolved = resolveInside(rootPath, candidate);
    if (resolved) return resolved;
  }
  return null;
}

/** 按 marketplace source 记录拉取 manifest（与 ZCode `loadMarketplaceFromSource` 同路由）。 */
export async function loadMarketplaceFromSource(
  source: KnownMarketplaceRecord["source"],
  options: { signal?: AbortSignal; fetchFn?: FetchFn } = {},
): Promise<LoadedMarketplace> {
  throwIfAborted(options.signal);
  switch (source.source) {
    case "settings": {
      throw new UnsupportedSourceError("marketplace", "settings");
    }
    case "npm": {
      throw new UnsupportedSourceError("marketplace", "npm");
    }
    case "hostPattern":
    case "pathPattern": {
      throw new UnsupportedSourceError("marketplace", source.source);
    }
    case "file": {
      const path = source.path ?? "";
      if (!path) throw new Error("Marketplace file source requires path");
      const text = await readFile(path, "utf-8");
      const manifest = parseManifestText(text);
      return { manifest, sourceRoot: dirname(path) };
    }
    case "directory": {
      const dir = source.path ?? "";
      if (!dir) throw new Error("Marketplace directory source requires path");
      const { manifest } = await readMarketplaceManifestFromDir(dir);
      return { manifest, sourceRoot: dir };
    }
    case "url": {
      const url = source.url ?? "";
      if (!url) throw new Error("Marketplace url source requires url");
      const parsed = await requestMarketplaceJson(
        url,
        source.headers,
        options.signal,
        options.fetchFn ?? fetch,
      );
      const manifest = parseMarketplaceManifest(parsed);
      if (!manifest) throw new Error("Marketplace manifest is invalid");
      return { manifest };
    }
    case "github": {
      const repo = source.repo ?? "";
      if (!repo) throw new Error("Marketplace github source requires repo");
      const url = `https://github.com/${repo}.git`;
      const resolved = await resolveRepositorySource({
        path: source.path,
        pin: source.ref,
        sparsePaths: source.sparsePaths,
        signal: options.signal,
        url,
        fetchFn: options.fetchFn,
      });
      try {
        const manifestPath = findMarketplaceManifestPath(resolved.path, source.path);
        if (!manifestPath) {
          throw new Error(`Marketplace manifest not found in GitHub repo: ${repo}`);
        }
        const text = await readFile(manifestPath, "utf-8");
        return {
          cleanup: resolved.cleanup,
          manifest: parseManifestText(text),
          sourceRoot: resolved.path,
        };
      } catch (error) {
        await cleanupBestEffort(resolved.cleanup);
        throw error;
      }
    }
    case "git": {
      const url = source.url ?? "";
      if (!url) throw new Error("Marketplace git source requires url");
      const resolved = await resolveRepositorySource({
        path: source.path,
        pin: source.ref,
        sparsePaths: source.sparsePaths,
        signal: options.signal,
        url,
        fetchFn: options.fetchFn,
      });
      try {
        const manifestPath = findMarketplaceManifestPath(resolved.path, source.path);
        if (!manifestPath) {
          throw new Error(`Marketplace manifest not found in git repo: ${url}`);
        }
        const text = await readFile(manifestPath, "utf-8");
        return {
          cleanup: resolved.cleanup,
          manifest: parseManifestText(text),
          sourceRoot: resolved.path,
        };
      } catch (error) {
        await cleanupBestEffort(resolved.cleanup);
        throw error;
      }
    }
    default:
      throw new UnsupportedSourceError("marketplace", source.source);
  }
}

// ── 插件源物化 ──

export interface PluginSourceResolveDeps {
  /** 存储根（内置 filesystem/sea 插件定位缓存用）。 */
  storageRoot: string;
  /** 市场快照目录（相对路径源的根）。 */
  marketplaceDir: string;
  /** 当前市场 manifest（决定 pluginBaseDir）。 */
  manifest?: PluginMarketplaceManifest | null;
  fetchFn?: FetchFn;
  signal?: AbortSignal;
}

function readRequiredString(
  source: Record<string, unknown>,
  field: string,
  label: string,
): string {
  const value = source[field];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Plugin ${label} source requires a non-empty ${field}`);
  }
  return value;
}

function readOptionalString(
  source: Record<string, unknown>,
  field: string,
): string | undefined {
  const value = source[field];
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

const ZIP_SHA256_PATTERN = /^[a-f0-9]{64}$/u;

/** source 里的身份钉（sha / commit / zip sha256），与 ZCode `readPluginSourceIdentityPin` 同表。 */
export function readPluginSourceIdentityPin(source: unknown): string | undefined {
  if (!isRecord(source)) return undefined;
  const sha256 = source.sha256;
  if (typeof sha256 === "string" && ZIP_SHA256_PATTERN.test(sha256.toLowerCase())) {
    return sha256;
  }
  if (typeof source.sha === "string") return source.sha;
  if (typeof source.commit === "string") return source.commit;
  return undefined;
}

function normalizeGitUrl(value: string): string {
  if (/^[^/]+\/[^/]+$/u.test(value) && !value.includes(":")) {
    return `https://github.com/${value}.git`;
  }
  return value;
}

async function resolveMarketplacePluginBaseDir(
  marketplaceDir: string,
  manifest: PluginMarketplaceManifest | null | undefined,
): Promise<string> {
  const pluginRoot = manifest?.pluginRoot;
  if (!pluginRoot) return marketplaceDir;
  const resolved = resolveInside(marketplaceDir, pluginRoot);
  return resolved && (await isDirectory(resolved)) ? resolved : marketplaceDir;
}

async function cloneAndSelectSubdir(input: {
  url: string;
  ref?: string;
  sha?: string;
  subdir?: string;
  pluginName: string;
  signal?: AbortSignal;
}): Promise<ResolvedSourceRoot> {
  const dir = await clonePluginSource(input.url, input.ref, input.sha, input.signal);
  const cleanup = async (): Promise<void> => {
    await rm(dir, { force: true, recursive: true });
  };
  if (!input.subdir) return { cleanup, path: dir };
  const subdir = resolveInside(dir, input.subdir);
  if (!subdir || !(await isDirectory(subdir))) {
    await cleanupBestEffort(cleanup);
    throw new Error(`Plugin source subdirectory does not exist: ${input.subdir}`);
  }
  return { cleanup, path: subdir };
}

/**
 * 把市场条目的 source 物化成本地插件根目录（与 ZCode `resolvePluginSourceRoot` 同路由）。
 *
 * 相对路径源的根是**市场快照目录**（`marketplaces/<id>/`，带 pluginRoot 时再进一层），
 * 不是当前工作区——市场目录树是权威源，工作区路径可以任意，混用会装错插件。
 */
export async function resolvePluginSourceRoot(
  entry: PluginMarketplaceEntry,
  deps: PluginSourceResolveDeps,
): Promise<ResolvedSourceRoot> {
  throwIfAborted(deps.signal);
  const source = entry.source;
  const pluginBaseDir = await resolveMarketplacePluginBaseDir(
    deps.marketplaceDir,
    deps.manifest,
  );

  // 内置 official 插件 seed 时 source 是裸字符串 "filesystem"/"sea"，
  // 插件已落盘在 cachePath（缺失时按 cache/<marketplace>/<name>/<version> 兜底）。
  if (source === "filesystem" || source === "sea") {
    const cachePath = entry.cachePath;
    if (cachePath && (await isDirectory(cachePath))) return { path: cachePath };
    throw new Error(
      `Bundled plugin cache directory missing: ${entry.name}@marketplaces`,
    );
  }

  if (typeof source === "string") {
    const local = resolveInside(pluginBaseDir, source.replace(/^\.\//, ""));
    if (local && (await isDirectory(local))) return { path: local };
    // 同名目录回退（条目没写 source 或 source 是裸名）：市场树里找 <pluginRoot>/<name>。
    const byName = join(pluginBaseDir, entry.name);
    if (await isDirectory(byName)) return { path: byName };
    throw new Error(`Unsupported or missing plugin source: ${source}`);
  }

  if (isRecord(source)) {
    const kind = typeof source.source === "string" ? source.source : "";
    if (kind === "directory") {
      const path = resolve(readRequiredString(source, "path", "directory"));
      if (await isDirectory(path)) return { path };
      throw new Error(`Plugin source directory does not exist: ${path}`);
    }
    if (kind === "github") {
      const repo = readRequiredString(source, "repo", "GitHub repo");
      return cloneAndSelectSubdir({
        url: `https://github.com/${repo}.git`,
        ref: readOptionalString(source, "ref"),
        sha: readPluginSourceIdentityPin(source),
        subdir: readOptionalString(source, "path"),
        pluginName: entry.name,
        signal: deps.signal,
      });
    }
    if (kind === "git") {
      const url = readRequiredString(source, "url", "Git URL");
      return cloneAndSelectSubdir({
        url,
        ref: readOptionalString(source, "ref"),
        sha: readPluginSourceIdentityPin(source),
        subdir: readOptionalString(source, "path"),
        pluginName: entry.name,
        signal: deps.signal,
      });
    }
    if (kind === "url") {
      const url = readRequiredString(source, "url", "URL");
      const type = readOptionalString(source, "type") ?? "";
      if (type === "zip") {
        const sha256 = source.sha256;
        if (typeof sha256 !== "string" || !sha256) {
          throw new Error("Plugin zip source sha256 is required");
        }
        const path = readOptionalString(source, "path");
        const stripRoot =
          typeof source.stripRoot === "boolean" ? source.stripRoot : undefined;
        return resolveHttpZipSource({
          url,
          sha256,
          path,
          stripRoot,
          signal: deps.signal,
          fetchFn: deps.fetchFn,
        });
      }
      if (type && type !== "git") {
        throw new UnsupportedSourceError("plugin", `url:${type}`);
      }
      return cloneAndSelectSubdir({
        url,
        ref: readOptionalString(source, "ref"),
        sha: readPluginSourceIdentityPin(source),
        pluginName: entry.name,
        signal: deps.signal,
      });
    }
    if (kind === "git-subdir") {
      const url = normalizeGitUrl(readRequiredString(source, "url", "git-subdir"));
      const sub = readRequiredString(source, "path", "git-subdir");
      return cloneAndSelectSubdir({
        url,
        ref: readOptionalString(source, "ref"),
        sha: readPluginSourceIdentityPin(source),
        subdir: sub,
        pluginName: entry.name,
        signal: deps.signal,
      });
    }
    if (kind === "npm" || kind === "pip") {
      throw new UnsupportedSourceError("plugin", kind);
    }
    throw new Error(
      `Plugin source is invalid or unsupported for ${entry.name}: ${kind || "missing kind"}`,
    );
  }

  const localByName = join(pluginBaseDir, entry.name);
  if (await isDirectory(localByName)) return { path: localByName };
  throw new Error(`Plugin source is not supported for ${entry.name}`);
}

/** 市场快照目录解析（供 service 层拼 marketplaceDir）。 */
export function marketplaceSnapshotDir(storageRoot: string, marketplace: string): string {
  return getMarketplaceDir(storageRoot, marketplace);
}

// 重新导出供 service.ts 单点引用（错误类型与下载原语不在本文件实现）。
export {
  PluginSourceMaterializationError,
  UnsupportedSourceError,
  ArchiveRequiresGitError,
  PluginZipDownloadError,
  getSourceDiagnosticCode,
  toSourceDiagnostic,
  redactPluginSource,
  cleanupBestEffort,
  type PluginSourceDiagnosticCode,
} from "./source-errors.js";
export { resolveHttpZipSource, type ResolvedSourceRoot } from "./zip.js";
export { requestMarketplaceJson } from "./http.js";
