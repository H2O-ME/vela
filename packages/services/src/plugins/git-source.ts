import { mkdir, mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runProcess } from "../process.js";
import type { FetchFn } from "./http.js";
import {
  ArchiveRequiresGitError,
  cleanupBestEffort,
  delayWithAbort,
  PluginSourceMaterializationError,
  PluginZipDownloadError,
  redactPluginSource,
  throwIfAborted,
} from "./source-errors.js";
import { isDirectory, isFile, resolveInside } from "./store.js";
import { resolveHttpZipSource, type ResolvedSourceRoot } from "./zip.js";

/**
 * GitHub 公开 HTTPS 仓 zipball + 系统 Git clone（ZCode github-archive-source 子集）。
 *
 * - 公开 HTTPS 仓优先 `api.github.com/repos/{o}/{r}/zipball/{pin}`
 *   （zipball 是 GitHub 服务端生成的快照，不带 .git 历史）；
 *   401/403/404 或仓内声明 submodule / LFS 时回退系统 Git clone——
 *   Archive 物化不了 submodule 与 LFS 指针，回退是语义必需不是优化；
 * - clone：`--depth 1`（带 sha 钉住时全量 clone 后 checkout）、网络型失败
 *   重试 3 次、单次超时 90 s；环境只走白名单且单独恢复代理/CA 变量
 *   （宿主进程的代理变量不进子进程白名单，见 pluginGitEnv 的说明）。
 */

const GIT_CLONE_MAX_ATTEMPTS = 3;
const GIT_COMMAND_TIMEOUT_MS = 90_000;
const GIT_CLONE_RETRY_DELAY_MS = 1_000;
const GITHUB_HOSTS = new Set(["github.com", "www.github.com"]);
const GITHUB_SEGMENT = /^[A-Za-z0-9_.-]+$/u;

/**
 * git 子进程环境：在 `buildBaseEnv()` 白名单基础上恢复网络代理与 CA，
 * 否则用户配了 HTTP_PROXY 的机器上 clone 全部超时
 * （ZCode `buildMarketplaceGitEnv` 同理由）。只恢复值不恢复密钥类变量。
 */
export function pluginGitEnv(
  sourceEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const keep = new Set(
    [
      "PATH", "PATHEXT", "SystemRoot", "windir", "TEMP", "TMP", "HOME",
      "USERPROFILE", "COMSPEC", "SHELL", "LANG", "LC_ALL", "APPDATA",
      "LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)",
      "HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy",
      "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy",
      "SSL_CERT_FILE", "NODE_EXTRA_CA_CERTS", "GIT_SSL_CAINFO",
    ].map((key) => key.toLowerCase()),
  );
  const picked: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (keep.has(key.toLowerCase()) && value !== undefined) picked[key] = value;
  }
  picked.GIT_TERMINAL_PROMPT = "0";
  picked.GIT_PAGER = "cat";
  picked.GIT_OPTIONAL_LOCKS = "0";
  return picked;
}

async function execGitCommand(
  args: string[],
  signal?: AbortSignal,
): Promise<{ stdout: string; stderr: string }> {
  throwIfAborted(signal);
  const result = await runProcess({
    executable: "git",
    args,
    cwd: tmpdir(),
    timeoutMs: GIT_COMMAND_TIMEOUT_MS,
    env: pluginGitEnv(),
    ...(signal ? { signal } : {}),
  }).catch((error: unknown) => {
    if (isCommandUnavailable(error)) {
      const source = args.find(
        (arg) => arg.includes("://") || arg.startsWith("git@") || arg.startsWith("git+"),
      );
      throw new PluginSourceMaterializationError(
        "plugin_git_unavailable",
        `System Git is required for plugin source ${redactPluginSource(source ?? args.at(-1) ?? "Git operation")}, but git is unavailable. Install Git, or use a public GitHub HTTPS or verified ZIP source.`,
      );
    }
    throw error;
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `git ${args[0] ?? ""} failed (${result.exitCode}): ${result.stderr.trim() || result.stdout.trim()}`,
    );
  }
  throwIfAborted(signal);
  return { stdout: result.stdout, stderr: result.stderr };
}

function isCommandUnavailable(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

function isRetryableGitCloneError(message: string): boolean {
  return /RPC failed|Operation timed out|Recv failure|expected flush|early EOF|remote end hung up|HTTP\/2 stream|Connection reset|ETIMEDOUT|ECONNRESET|network timeout/iu.test(
    message,
  );
}

async function execGitCloneWithRetry(
  args: string[],
  targetDir: string,
  signal?: AbortSignal,
): Promise<void> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= GIT_CLONE_MAX_ATTEMPTS; attempt += 1) {
    throwIfAborted(signal);
    if (attempt > 1) {
      await rm(targetDir, { force: true, recursive: true });
      await mkdir(targetDir, { recursive: true });
    }
    try {
      await execGitCommand(args, signal);
      return;
    } catch (error) {
      lastError = error;
      const message = error instanceof Error ? error.message : String(error);
      if (attempt >= GIT_CLONE_MAX_ATTEMPTS || !isRetryableGitCloneError(message)) {
        throw error;
      }
      await delayWithAbort(GIT_CLONE_RETRY_DELAY_MS * attempt, signal);
    }
  }
  throw lastError;
}

/** 市场仓库 clone：浅 clone + 可选 sparse（ZCode `cloneMarketplaceSource`）。 */
async function cloneMarketplaceSource(
  url: string,
  ref?: string,
  sparsePaths?: string[],
  signal?: AbortSignal,
): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "vela-marketplace-src-"));
  const args = ["clone", "--depth", "1"];
  if (ref) args.push("--branch", ref);
  if (sparsePaths?.length) args.push("--filter=blob:none", "--sparse");
  args.push(url, dir);
  try {
    await execGitCloneWithRetry(args, dir, signal);
    if (sparsePaths?.length) {
      await execGitCommand(["-C", dir, "sparse-checkout", "set", ...sparsePaths], signal);
    }
    return dir;
  } catch (error) {
    await rm(dir, { force: true, recursive: true });
    throw error;
  }
}

/** 插件仓库 clone：sha 钉住时全量 clone 再 checkout（ZCode `clonePluginSource`）。 */
export async function clonePluginSource(
  url: string,
  ref?: string,
  sha?: string,
  signal?: AbortSignal,
): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "vela-plugin-src-"));
  const args = ["clone"];
  if (!sha) args.push("--depth", "1");
  if (ref) args.push("--branch", ref);
  args.push(url, dir);
  try {
    await execGitCloneWithRetry(args, dir, signal);
    if (sha) await execGitCommand(["-C", dir, "checkout", sha], signal);
    return dir;
  } catch (error) {
    await rm(dir, { force: true, recursive: true });
    throw error;
  }
}

// ── GitHub 公开 HTTPS 仓 zipball（ZCode github-archive-source 子集） ──

export interface PublicGitHubRepository {
  owner: string;
  repo: string;
}

export function parsePublicGitHubRepositoryUrl(
  value: string,
): PublicGitHubRepository | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" ||
    !GITHUB_HOSTS.has(url.hostname.toLowerCase()) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    return null;
  }
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments.length !== 2) return null;
  const owner = segments[0] ?? "";
  const repo = (segments[1] ?? "").replace(/\.git$/u, "");
  if (
    !owner ||
    !repo ||
    owner === "." ||
    owner === ".." ||
    repo === "." ||
    repo === ".." ||
    !GITHUB_SEGMENT.test(owner) ||
    !GITHUB_SEGMENT.test(repo)
  ) {
    return null;
  }
  return { owner, repo };
}

export function buildGitHubArchiveUrl(
  repository: PublicGitHubRepository,
  pin = "HEAD",
): string {
  const normalizedPin = pin.trim() || "HEAD";
  return `https://api.github.com/repos/${repository.owner}/${repository.repo}/zipball/${encodeURIComponent(normalizedPin)}`;
}

export function shouldFallbackGitHubArchiveToGit(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    error instanceof ArchiveRequiresGitError ||
    (error instanceof PluginZipDownloadError &&
      (error.status === 401 || error.status === 403 || error.status === 404)) ||
    /plugin zip entry symlinks are not supported|unsupported plugin zip entry type/iu.test(message)
  );
}

async function directoryDeclaresGitLfs(
  dir: string,
  includeSubdirectories: boolean,
): Promise<boolean> {
  try {
    const text = await readFile(join(dir, ".gitattributes"), "utf-8");
    if (/filter=lfs\b/u.test(text)) return true;
  } catch {
    // 无 .gitattributes 就没有 LFS 声明。
  }
  if (!includeSubdirectories) return false;
  // 子目录纳入时逐层看 .gitattributes（与 ZCode 同深度：整仓扫描）。
  try {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === ".git") continue;
      const sub = join(dir, entry.name);
      try {
        const st = await stat(join(sub, ".gitattributes"));
        if (!st.isFile()) continue;
        const text = await readFile(join(sub, ".gitattributes"), "utf-8");
        if (/filter=lfs\b/u.test(text)) return true;
      } catch {
        continue;
      }
    }
  } catch {
    // 扫描失败不阻断主链路。
  }
  return false;
}

async function detectRequiredGitSemantics(
  repositoryRoot: string,
  selectedRoot: string,
): Promise<string | null> {
  // Archive 不会物化 submodule 或 Git LFS 对象；把指针文件当插件安装会得到
  // 表面成功但运行时缺文件的损坏缓存（ZCode 同判断）。
  if (await isFile(join(repositoryRoot, ".gitmodules"))) {
    return "repository declares Git submodules";
  }
  if (await directoryDeclaresGitLfs(repositoryRoot, selectedRoot === repositoryRoot)) {
    return "repository declares Git LFS filters";
  }
  if (selectedRoot !== repositoryRoot) {
    if (await directoryDeclaresGitLfs(selectedRoot, true)) {
      return "selected plugin path declares Git LFS filters";
    }
  }
  return null;
}

/** 公开 GitHub HTTPS 仓 → zipball 本地目录；不可用时抛 ArchiveRequiresGitError / 下载错误。 */
export async function resolveGitHubArchiveSource(input: {
  path?: string;
  pin?: string;
  signal?: AbortSignal;
  url: string;
  fetchFn?: FetchFn;
}): Promise<ResolvedSourceRoot> {
  const repository = parsePublicGitHubRepositoryUrl(input.url);
  if (!repository) {
    throw new ArchiveRequiresGitError(
      `source is not a public GitHub HTTPS repository: ${input.url}`,
    );
  }
  const resolved = await resolveHttpZipSource({
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "Vela-Plugin-Installer",
    },
    requireSingleRoot: true,
    signal: input.signal,
    stripRoot: true,
    url: buildGitHubArchiveUrl(repository, input.pin),
    fetchFn: input.fetchFn,
  });
  try {
    let selectedPath = resolved.path;
    if (input.path) {
      const subdir = resolveInside(resolved.path, input.path);
      if (!subdir || !(await isDirectory(subdir))) {
        throw new Error(`Plugin source subdirectory does not exist: ${input.path}`);
      }
      selectedPath = subdir;
    }
    const gitReason = await detectRequiredGitSemantics(resolved.path, selectedPath);
    if (gitReason) throw new ArchiveRequiresGitError(gitReason);
    return { cleanup: resolved.cleanup, path: selectedPath };
  } catch (error) {
    await cleanupBestEffort(resolved.cleanup);
    throw error;
  }
}

/** 仓库源统一入口：公开 GitHub HTTPS 仓先 Archive，不可用时系统 Git clone（ZCode `resolveRepositoryMarketplaceSource`）。 */
export async function resolveRepositorySource(input: {
  path?: string;
  pin?: string;
  ref?: string;
  sparsePaths?: string[];
  signal?: AbortSignal;
  url: string;
  fetchFn?: FetchFn;
}): Promise<ResolvedSourceRoot> {
  // sparsePaths 场景 Archive 要下载整仓、且没有等价投影，保持系统 Git 路由（ZCode 同决策）。
  if (!input.sparsePaths?.length) {
    try {
      return await resolveGitHubArchiveSource({
        path: input.path,
        pin: input.pin ?? input.ref,
        signal: input.signal,
        url: input.url,
        fetchFn: input.fetchFn,
      });
    } catch (error) {
      if (!shouldFallbackGitHubArchiveToGit(error)) {
        throw new PluginSourceMaterializationError(
          "plugin_archive_fetch_failed",
          `Failed to materialize public GitHub plugin source archive ${redactPluginSource(input.url)}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }
  const dir = await resolveGitClone(input);
  return {
    cleanup: async () => {
      await rm(dir, { force: true, recursive: true });
    },
    path: dir,
  };
}

async function resolveGitClone(input: {
  path?: string;
  ref?: string;
  sparsePaths?: string[];
  signal?: AbortSignal;
  url: string;
}): Promise<string> {
  const dir = input.sparsePaths?.length
    ? await cloneMarketplaceSource(input.url, input.ref, input.sparsePaths, input.signal)
    : await clonePluginSource(input.url, input.ref, undefined, input.signal);
  if (!input.path) return dir;
  throwIfAborted(input.signal);
  const subdir = resolveInside(dir, input.path);
  if (!subdir || !(await isDirectory(subdir))) {
    await rm(dir, { force: true, recursive: true }).catch(() => undefined);
    throw new Error(`Plugin source subdirectory does not exist: ${input.path}`);
  }
  return subdir;
}
