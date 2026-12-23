import { mkdir } from "node:fs/promises";
import { mcpServerConfigSchema, type McpServerConfig } from "@vela/shared";
import { readPluginMcpConfigEntries } from "./components.js";
import { isRecord, readPluginManifestFromRoot } from "./manifest.js";
import {
  getPluginDataDir,
  installedPluginPath,
  isDirectory,
  loadEnabledPlugins,
  loadInstalledPlugins,
  type PluginStorePaths,
} from "./store.js";

/**
 * 启用插件的 MCP 服务器投影（移植 ZCode plugin loader 的 `adapters/src/plugins/mcp.ts` 子集）。
 *
 * 约定与 ZCode 一致：
 * - 配置来自插件根 `.mcp.json` 与 manifest `mcpServers`（内联对象或相对路径）；
 * - 运行时 server key 命名空间化为 `plugin:<plugin-name>:<server-name>`，
 *   避免不同插件的同名 server 互相覆盖；
 * - `${ZCODE_PLUGIN_ROOT}` / `${CLAUDE_PLUGIN_ROOT}` / `${ZCODE_PLUGIN_DATA}` /
 *   `${CLAUDE_PLUGIN_DATA}` / `${ZCODE_PROJECT_DIR}` / `${CLAUDE_PROJECT_DIR}` /
 *   `${user_config.<key>}` 在配置字符串中展开；
 * - 配置非法（缺命令/地址、字段类型错）跳过该条并返回诊断，不阻断其它插件；
 * - 插件停用或未安装时不产出任何 server。
 */

export interface ResolvedPluginMcpServer {
  /** 运行时命名空间名 `plugin:<plugin-name>:<server-name>`。 */
  serverName: string;
  pluginId: string;
  pluginName: string;
  serverKey: string;
  config: McpServerConfig;
  sourcePath: string;
}

export interface PluginMcpResolution {
  servers: ResolvedPluginMcpServer[];
  diagnostics: Array<{ pluginId: string; server: string; message: string }>;
}

function stringifyUserConfigDefaults(
  manifest: Record<string, unknown> | null,
): Record<string, string> {
  const declared = manifest?.userConfig;
  if (!isRecord(declared)) return {};
  const values: Record<string, string> = {};
  for (const [key, raw] of Object.entries(declared)) {
    if (!isRecord(raw)) continue;
    const value = raw.default;
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      values[key] = String(value);
    }
  }
  return values;
}

function buildSubstitutions(input: {
  rootPath: string;
  pluginDataDir: string;
  projectDir: string;
  userConfig: Record<string, string>;
}): Record<string, string> {
  const map: Record<string, string> = {
    ZCODE_PLUGIN_ROOT: input.rootPath,
    CLAUDE_PLUGIN_ROOT: input.rootPath,
    ZCODE_PLUGIN_DATA: input.pluginDataDir,
    CLAUDE_PLUGIN_DATA: input.pluginDataDir,
    ZCODE_PROJECT_DIR: input.projectDir,
    CLAUDE_PROJECT_DIR: input.projectDir,
  };
  for (const [key, value] of Object.entries(input.userConfig)) {
    map[`user_config.${key}`] = value;
  }
  return map;
}

function expandTemplate(value: string, substitutions: Record<string, string>): string {
  return value.replace(/\$\{([^{}]+)\}/g, (match, name: string) => {
    const key = name.trim();
    return Object.prototype.hasOwnProperty.call(substitutions, key)
      ? substitutions[key]!
      : match;
  });
}

function expandValue(value: unknown, substitutions: Record<string, string>): unknown {
  if (typeof value === "string") return expandTemplate(value, substitutions);
  if (Array.isArray(value)) {
    return value.map((item) => expandValue(item, substitutions));
  }
  if (isRecord(value)) {
    const result: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value)) {
      result[key] = expandValue(nested, substitutions);
    }
    return result;
  }
  return value;
}

function readStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.filter((item): item is string => typeof item === "string");
  return items.length === value.length ? items : undefined;
}

function readStringMap(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const result: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (typeof raw !== "string") continue;
    result[key] = raw;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function readPositiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.trunc(value)
    : undefined;
}

/** 把插件侧宽松 MCP 配置归一成 Vela 严格 `McpServerConfig`；不合法返回 null。 */
function normalizeServerConfig(
  raw: unknown,
  substitutions: Record<string, string>,
): McpServerConfig | null {
  if (!isRecord(raw)) return null;
  const expanded = expandValue(raw, substitutions);
  if (!isRecord(expanded)) return null;
  const rawType = typeof expanded.type === "string" ? expanded.type.toLowerCase() : "";
  const isStdio =
    rawType === "stdio" || (rawType === "" && typeof expanded.command === "string");
  const common = {
    ...(typeof expanded.enabled === "boolean" ? { enabled: expanded.enabled } : {}),
    ...(typeof expanded.alwaysLoad === "boolean" ? { alwaysLoad: expanded.alwaysLoad } : {}),
    ...(readPositiveInt(expanded.timeoutMs ?? expanded.timeout) !== undefined
      ? { timeoutMs: readPositiveInt(expanded.timeoutMs ?? expanded.timeout)! }
      : {}),
  };
  if (isStdio) {
    if (typeof expanded.command !== "string" || expanded.command.trim().length === 0) {
      return null;
    }
    const args = expanded.args === undefined ? undefined : readStringArray(expanded.args);
    if (expanded.args !== undefined && args === undefined) return null;
    const env = expanded.env === undefined ? undefined : readStringMap(expanded.env);
    if (expanded.env !== undefined && env === undefined) return null;
    const candidate = {
      ...common,
      type: "stdio",
      command: expanded.command,
      ...(args ? { args } : {}),
      ...(typeof expanded.cwd === "string" && expanded.cwd.length > 0 ? { cwd: expanded.cwd } : {}),
      ...(env ? { env } : {}),
    };
    const parsed = mcpServerConfigSchema.safeParse(candidate);
    return parsed.success ? parsed.data : null;
  }
  const type = rawType === "sse" ? "sse" : rawType === "http" || rawType === "streamable-http" || rawType === ""
    ? "http"
    : null;
  if (type === null || typeof expanded.url !== "string" || expanded.url.trim().length === 0) {
    return null;
  }
  const headers = expanded.headers === undefined ? undefined : readStringMap(expanded.headers);
  if (expanded.headers !== undefined && headers === undefined) return null;
  const candidate = {
    ...common,
    type,
    url: expanded.url,
    ...(headers ? { headers } : {}),
  };
  const parsed = mcpServerConfigSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

/**
 * 解析所有启用插件的 MCP 服务器。
 *
 * `projectDirectory` 是 `${ZCODE_PROJECT_DIR}` 的展开值：Vela 的 MCP 适配器
 * 是 Host 级共享实例，宿主调用方传入当前项目的根目录或用户主目录兜底。
 */
export async function resolveEnabledPluginMcpServers(input: {
  paths: PluginStorePaths;
  storageRoot: string;
  cliConfigFile: string;
  projectDirectory: string;
}): Promise<PluginMcpResolution> {
  const installed = await loadInstalledPlugins(input.paths);
  const enabled = await loadEnabledPlugins(input.cliConfigFile);
  const servers: ResolvedPluginMcpServer[] = [];
  const diagnostics: PluginMcpResolution["diagnostics"] = [];
  for (const record of installed) {
    if (!(enabled[record.id] ?? true)) continue;
    const rootPath = installedPluginPath(input.storageRoot, record);
    if (!(await isDirectory(rootPath))) continue;
    const loaded = await readPluginManifestFromRoot(rootPath).catch(() => null);
    const manifest = loaded?.manifest ?? null;
    const pluginName =
      typeof manifest?.name === "string" && manifest.name.trim().length > 0
        ? manifest.name.trim()
        : record.name;
    const entries = await readPluginMcpConfigEntries(rootPath, manifest);
    if (entries.length === 0) continue;
    const dataDir = getPluginDataDir(input.storageRoot, record.id);
    await mkdir(dataDir, { recursive: true }).catch(() => undefined);
    const substitutions = buildSubstitutions({
      rootPath,
      pluginDataDir: dataDir,
      projectDir: input.projectDirectory,
      userConfig: stringifyUserConfigDefaults(manifest),
    });
    for (const entry of entries) {
      const config = normalizeServerConfig(entry.config, substitutions);
      if (!config) {
        diagnostics.push({
          pluginId: record.id,
          server: entry.name,
          message: "Invalid MCP server configuration",
        });
        continue;
      }
      servers.push({
        serverName: `plugin:${pluginName}:${entry.name}`,
        pluginId: record.id,
        pluginName,
        serverKey: entry.name,
        config,
        sourcePath: entry.sourcePath,
      });
    }
  }
  return { servers, diagnostics };
}
