import { readdir, readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { readSkillFrontmatter } from "../skills/frontmatter.js";
import { scanSkillFilesUnderRoot } from "../skills/discovery.js";
import { isRecord } from "./manifest.js";
import { isDirectory, resolveInside } from "./store.js";

/**
 * 插件组件枚举（移植 ZCode adapters 的 `plugin-components.ts` 子集）。
 *
 * 在插件根目录上按 ZCode 的目录规则枚举组件（名称 + 可选描述）：
 * - `agent` / `command`：manifest 声明的目录（字符串/数组）+ 默认 `agents/`、`commands/`
 *   下的 .md 文件；声明也可以是对象形状（`{ name: { description } }`），直接取描述；
 * - `skill`：有声明只用声明路径（单技能入口不下钻），无声明用默认 `skills/`；
 *   扫描不跟随符号链接（插件内容不可信，信任边界），与 ZCode
 *   `scanSkillFilesUnderRoot(dir, { followSymbolicLinks: false, stopAtSkill: true })` 同语义；
 * - `hook`：只取事件名（manifest.hooks 的键，或 `{ hooks: {...} }` 嵌套形状），
 *   不构造可执行 hook；
 * - `mcp`：manifest.mcpServers 的键名（.mcp.json 文件一期只读 manifest 内声明，
 *   文件形状与 ZCode 的 loader 一致，接入运行时时再读）。
 *
 * 纯文件读取，不跟随 symlink 枚举（skills 复用有界扫描器），单个组件读失败跳过，
 * 不阻断整体枚举。声明路径一律 `resolveInside` 夹取，越界路径丢弃。
 */

export type PluginComponentKind = "agent" | "command" | "skill" | "hook" | "mcp";

export interface PluginComponentItem {
  name: string;
  description?: string;
  /** agent 的源文件路径（会话运行时按路径回溯用，不进协议投影）。 */
  sourcePath?: string;
}

export interface PluginComponentGroup {
  kind: PluginComponentKind;
  items: PluginComponentItem[];
}

type PluginManifestLike = Record<string, unknown> & {
  agents?: unknown;
  commands?: unknown;
  skills?: unknown;
  hooks?: unknown;
  mcpServers?: unknown;
};

interface FrontmatterLite {
  name?: string;
  description?: string;
}

async function readFrontmatterLite(filePath: string): Promise<FrontmatterLite> {
  try {
    const text = await readFile(filePath, "utf-8");
    const parsed = readSkillFrontmatter(text);
    const result: FrontmatterLite = {};
    const name = parsed.name.trim();
    if (name) result.name = name;
    const description = parsed.description.trim();
    if (description) result.description = description;
    return result;
  } catch {
    return {};
  }
}

/** 解析组件目录；skills 声明优先且不与默认合并，其他组件默认目录 + 声明合并（ZCode `collectComponentDirs`）。 */
async function collectComponentDirs(
  rootPath: string,
  manifestField: unknown,
  defaultDir: "agents" | "commands" | "skills",
): Promise<string[]> {
  const dirs: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string): void => {
    const resolvedPath = resolveInside(rootPath, raw.replace(/^\.\//, ""));
    if (!resolvedPath || seen.has(resolvedPath)) return;
    seen.add(resolvedPath);
    dirs.push(resolvedPath);
  };
  const defaultPath = join(rootPath, defaultDir);
  if (
    (defaultDir !== "skills" || manifestField === undefined) &&
    (await isDirectory(defaultPath))
  ) {
    add(defaultDir);
  }
  if (typeof manifestField === "string") {
    add(manifestField);
  } else if (Array.isArray(manifestField)) {
    for (const value of manifestField) {
      if (typeof value === "string") add(value);
    }
  }
  return dirs;
}

/** command/agent：对象声明直接取描述；目录形状读 .md frontmatter。 */
async function collectMarkdownComponents(
  rootPath: string,
  manifestField: unknown,
  defaultDir: "agents" | "commands",
): Promise<PluginComponentItem[]> {
  const items: PluginComponentItem[] = [];
  const seen = new Set<string>();

  if (isRecord(manifestField)) {
    for (const [rawName, rawMeta] of Object.entries(manifestField)) {
      const name = rawName.trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      const description =
        isRecord(rawMeta) && typeof rawMeta.description === "string"
          ? rawMeta.description.trim()
          : undefined;
      items.push(
        description
          ? { name, description }
          : { name },
      );
    }
    return items;
  }

  const dirs = await collectComponentDirs(rootPath, manifestField, defaultDir);
  for (const dir of dirs) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    const fileNames = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
      .map((entry) => entry.name);
    for (const fileName of fileNames) {
      const path = join(dir, fileName);
      const fm = await readFrontmatterLite(path);
      const name = fm.name ?? fileName.slice(0, -".md".length);
      if (!name || seen.has(name)) continue;
      seen.add(name);
      items.push({
        name,
        ...(fm.description ? { description: fm.description } : {}),
        ...(defaultDir === "agents" ? { sourcePath: path } : {}),
      });
    }
  }
  return items;
}

/** skill：声明路径优先；信任边界是不跟随符号链接（scanSkillFilesUnderRoot 的 followSymbolicLinks:false）。 */
async function collectSkillComponents(
  rootPath: string,
  manifestField: unknown,
): Promise<PluginComponentItem[]> {
  const items: PluginComponentItem[] = [];
  const seenFiles = new Set<string>();
  const seenNames = new Set<string>();
  const dirs = await collectComponentDirs(rootPath, manifestField, "skills");
  for (const dir of dirs) {
    let skillFiles: string[];
    try {
      skillFiles = await scanSkillFilesUnderRoot(dir, {
        followSymbolicLinks: false,
        stopAtSkill: true,
      });
    } catch {
      continue;
    }
    const freshFiles = skillFiles.filter((skillFile) => {
      if (seenFiles.has(skillFile)) return false;
      seenFiles.add(skillFile);
      return true;
    });
    for (const skillFile of freshFiles) {
      const fm = await readFrontmatterLite(skillFile);
      const name = fm.name ?? basename(dirname(skillFile));
      if (!name || seenNames.has(name)) continue;
      seenNames.add(name);
      items.push(fm.description ? { name, description: fm.description } : { name });
    }
  }
  return items;
}

/** hook 事件名（已合并的 hooks 记录；只展示名，不构造执行体）。 */
function collectHookEvents(hooksField: Record<string, unknown> | null): string[] {
  if (!hooksField) return [];
  const seen = new Set<string>();
  const names: string[] = [];
  for (const event of Object.keys(hooksField)) {
    const name = event.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}

function extractHookMap(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value)) return null;
  if (isRecord(value.hooks)) return value.hooks;
  return value;
}

/**
 * 读插件 hook 配置：`hooks/hooks.json` 与 manifest `hooks` 合并（与 ZCode
 * `plugins/describe` 的 hook 枚举口径一致）。manifest `hooks` 可以是内联对象
 * 或指向 JSON 文件的相对路径；文件都缺失/损坏时返回 null，不阻断插件加载。
 */
export async function readPluginHooksConfig(
  rootPath: string,
  manifest: Record<string, unknown> | null,
): Promise<Record<string, unknown> | null> {
  const merged: Record<string, unknown> = {};
  const fileMap = extractHookMap(await readJsonUnderRoot(rootPath, "hooks/hooks.json"));
  if (fileMap) Object.assign(merged, fileMap);
  const declared = manifest?.hooks;
  if (typeof declared === "string") {
    const resolved = resolveInside(rootPath, declared.replace(/^\.\//, ""));
    if (resolved) {
      const declaredMap = extractHookMap(await readJsonFile(resolved));
      if (declaredMap) Object.assign(merged, declaredMap);
    }
  } else {
    const declaredMap = extractHookMap(declared);
    if (declaredMap) Object.assign(merged, declaredMap);
  }
  return Object.keys(merged).length > 0 ? merged : null;
}

/** 从 `.mcp.json` / manifest.mcpServers 读取到的单条 MCP 配置（未展开变量）。 */
export interface PluginMcpSource {
  name: string;
  config: unknown;
  sourcePath: string;
}

function extractMcpServerMap(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value)) return null;
  if (isRecord(value.mcpServers)) return value.mcpServers;
  const values = Object.values(value);
  if (values.length > 0 && values.every((item) => isRecord(item))) {
    return value;
  }
  return null;
}

async function readJsonFile(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as unknown;
  } catch {
    return undefined;
  }
}

async function readJsonUnderRoot(rootPath: string, relativePath: string): Promise<unknown> {
  const resolved = resolveInside(rootPath, relativePath);
  if (!resolved) return undefined;
  return readJsonFile(resolved);
}

/**
 * 读插件 MCP 配置：根目录 `.mcp.json` 与 manifest `mcpServers` 合并。
 *
 * 两者在同一 server 名上冲突时 manifest 内联声明优先（manifest 是插件作者
 * 对本插件的显式覆盖）；manifest `mcpServers` 也支持指向相对 JSON 文件
 * （Claude 插件常见 `mcpServers: "./.mcp.json"`）。路径一律夹在插件根内。
 */
export async function readPluginMcpConfigEntries(
  rootPath: string,
  manifest: Record<string, unknown> | null,
): Promise<PluginMcpSource[]> {
  const entries = new Map<string, PluginMcpSource>();
  const add = (map: Record<string, unknown> | null, sourcePath: string): void => {
    if (!map) return;
    for (const [rawName, config] of Object.entries(map)) {
      const name = rawName.trim();
      if (!name || !isRecord(config)) continue;
      entries.set(name, { name, config, sourcePath });
    }
  };
  const rootMcpPath = join(rootPath, ".mcp.json");
  add(extractMcpServerMap(await readJsonFile(rootMcpPath)), rootMcpPath);
  const declared = manifest?.mcpServers;
  if (typeof declared === "string") {
    const resolved = resolveInside(rootPath, declared.replace(/^\.\//, ""));
    if (resolved) {
      add(extractMcpServerMap(await readJsonFile(resolved)), resolved);
    }
  } else {
    add(extractMcpServerMap(declared), "plugin.json#mcpServers");
  }
  return [...entries.values()];
}

/** mcp server 名单（`.mcp.json` + manifest.mcpServers 合并后的键）。 */
async function collectMcpNames(
  rootPath: string,
  manifest: PluginManifestLike | null,
): Promise<string[]> {
  return (await readPluginMcpConfigEntries(rootPath, manifest)).map(
    (entry) => entry.name,
  );
}

/**
 * 在插件根目录上枚举全部组件（顺序与 ZCode 详情页一致：agent/command/skill/hook/mcp）。
 * manifest 可以为 null（枚举 marketplace 条目未落盘的插件时，derecognize 组件）。
 */
export async function enumeratePluginComponents(
  rootPath: string,
  manifest: PluginManifestLike | null,
): Promise<PluginComponentGroup[]> {
  const groups: PluginComponentGroup[] = [];
  const agentItems = await collectMarkdownComponents(rootPath, manifest?.agents, "agents");
  if (agentItems.length > 0) groups.push({ kind: "agent", items: agentItems });

  const commandItems = await collectMarkdownComponents(
    rootPath,
    manifest?.commands,
    "commands",
  );
  if (commandItems.length > 0) groups.push({ kind: "command", items: commandItems });

  const skillItems = await collectSkillComponents(rootPath, manifest?.skills);
  if (skillItems.length > 0) groups.push({ kind: "skill", items: skillItems });

  const hookItems = collectHookEvents(await readPluginHooksConfig(rootPath, manifest))
    .map((name) => ({ name }));
  if (hookItems.length > 0) groups.push({ kind: "hook", items: hookItems });

  const mcpItems = (await collectMcpNames(rootPath, manifest)).map((name) => ({ name }));
  if (mcpItems.length > 0) groups.push({ kind: "mcp", items: mcpItems });

  return groups;
}

/** 组件类型集合（overview 投影用：available/installed 的 componentTypes）。 */
export function componentKindsOf(groups: PluginComponentGroup[]): PluginComponentKind[] {
  return groups.map((group) => group.kind);
}
