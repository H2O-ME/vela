import { join } from "node:path";
import { enumeratePluginComponents } from "./components.js";
import { readPluginManifestFromRoot } from "./manifest.js";
import {
  installedPluginPath,
  isDirectory,
  loadEnabledPlugins,
  loadInstalledPlugins,
  type PluginStorePaths,
} from "./store.js";

/**
 * 启用插件投影（给技能/命令/子代理发现用的只读视图）。
 *
 * 宿主装配点（host.ts）把这里的目录喂给技能服务的 `extraSkillRoots`、
 * 斜杠目录的 `resolveExtraCommandRoots` 与 runtime 的 `pluginCommandRoots`；
 * 三条链路共用同一份启用态判定（config.json enabledPlugins，缺省启用），
 * 不另存第二份队列。
 */

export interface EnabledPluginProjection {
  pluginId: string;
  name: string;
  marketplace: string;
  rootPath: string;
  /** 保证存在的根（skills/commands/agents 子目录在此之下）。 */
  skillRoots: string[];
  commandRoots: string[];
  agentRoots: string[];
  /** manifest 声明但 Vela 一期不执行的组件（hooks/mcp），仅作诊断登记。 */
  unsupportedComponents: Array<"hook" | "mcp" | "lsp">;
}

/** 给技能/命令发现喂插件根的最小契约（Host 装配点与运行时共用）。 */
export type EnabledPluginCommandRoot = { path: string; pluginId: string };

/**
 * 插件 manifest 里声明的组件目录（相对插件根）。
 *
 * 技能/命令/子代理的发现走的是「目录存在才喂根」的投影（见
 * `listEnabledPluginProjections`）：真实插件常把技能放在 manifest 的
 * `skills` 声明路径（如 mimosa 的 `payload/skills`），根目录下根本没有
 * `skills/`——固定拼 `<root>/skills` 会喂一个不存在的根，技能发现扫到
 * 空目录、运行时永远看不到插件技能。这里按 manifest 声明路径解析成
 * 实际存在的目录喂给发现链路；声明缺失时回落默认目录名。
 */
export async function resolveDeclaredComponentRoots(input: {
  rootPath: string;
  manifest: Record<string, unknown> | null;
  field: "skills" | "commands" | "agents";
}): Promise<string[]> {
  const { rootPath, manifest, field } = input;
  const declared = manifest?.[field];
  const defaults: Record<string, string> = {
    skills: "skills",
    commands: "commands",
    agents: "agents",
  };
  const candidates: string[] = [];
  const pushCandidate = (raw: string): void => {
    const cleaned = raw.replace(/^\.\//, "");
    if (!cleaned) return;
    const resolved = join(rootPath, cleaned);
    if (!candidates.includes(resolved)) candidates.push(resolved);
  };
  if (typeof declared === "string") pushCandidate(declared);
  else if (Array.isArray(declared)) {
    for (const value of declared) {
      if (typeof value === "string") pushCandidate(value);
    }
  }
  // 无声明（或声明为空）时回落默认目录；有声明时只喂声明路径
  // （与 collectComponentDirs 的 skills 语义一致，避免喂不存在的默认根）。
  const fallback = defaults[field];
  if (candidates.length === 0 && fallback) pushCandidate(fallback);
  const existing: string[] = [];
  for (const candidate of candidates) {
    if (await isDirectory(candidate)) existing.push(candidate);
  }
  return existing;
}

export async function listEnabledPluginProjections(input: {
  paths: PluginStorePaths;
  storageRoot: string;
  cliConfigFile: string;
}): Promise<EnabledPluginProjection[]> {
  const installed = await loadInstalledPlugins(input.paths);
  const enabled = await loadEnabledPlugins(input.cliConfigFile);
  const projections: EnabledPluginProjection[] = [];
  for (const record of installed) {
    if (!(enabled[record.id] ?? true)) continue;
    const root = installedPluginPath(input.storageRoot, record);
    if (!(await isDirectory(root))) continue;
    const manifest = await readPluginManifestFromRoot(root).catch(() => null);
    const groups = await enumeratePluginComponents(
      root,
      manifest?.manifest ?? null,
    ).catch(() => []);
    const hasKind = (kind: string) => groups.some((g) => g.kind === kind);
    const manifestRecord = manifest?.manifest ?? null;
    // 喂发现链路的根必须存在：按 manifest 声明路径解析（真实插件的技能
    // 常在 payload/ 等声明目录下），声明路径不存在时不喂。
    const skillRoots = hasKind("skill")
      ? await resolveDeclaredComponentRoots({
          rootPath: root,
          manifest: manifestRecord,
          field: "skills",
        })
      : [];
    const commandRoots = hasKind("command")
      ? await resolveDeclaredComponentRoots({
          rootPath: root,
          manifest: manifestRecord,
          field: "commands",
        })
      : [];
    const agentRoots = hasKind("agent")
      ? await resolveDeclaredComponentRoots({
          rootPath: root,
          manifest: manifestRecord,
          field: "agents",
        })
      : [];
    projections.push({
      pluginId: record.id,
      name: record.name,
      marketplace: record.marketplace,
      rootPath: root,
      skillRoots,
      commandRoots,
      agentRoots,
      unsupportedComponents: groups
        .filter((g) => g.kind === "hook" || g.kind === "mcp")
        .map((g) => g.kind as "hook" | "mcp"),
    });
  }
  return projections;
}

export async function listEnabledPluginCommandRoots(input: {
  paths: PluginStorePaths;
  storageRoot: string;
  cliConfigFile: string;
}): Promise<EnabledPluginCommandRoot[]> {
  const projections = await listEnabledPluginProjections(input);
  return projections.flatMap((projection) =>
    projection.commandRoots.map((path) => ({
      path,
      pluginId: projection.pluginId,
    })),
  );
}
