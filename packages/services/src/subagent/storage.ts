import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import {
  createAgentStateId,
  modelSelectionSchema,
  parseSubagentMarkdown,
  type AgentDiagnostic,
  type AgentScope,
  type AgentSummary,
  type ModelSelection,
} from "@vela/shared";

/**
 * 子智能体定义文件的发现与磁盘状态。
 *
 * 照 ZCode `subagentsService.ts` 的 `discoverFileAgents` / `collectAgentMarkdownPaths`
 * / `readAgentStateFile` / `writeAgentStateFile` 移植，按 Vela 的目录约定调整：
 *
 * - 用户级：`<userData>/agents/*.md`（Vela 没有 `~/.zcode/cli` 配置体系，
 *   `app-paths.ts` 的 `agentsDir` 就是用户级 profile 目录——注意它同时是
 *   子代理**输出**目录，输出在 `<agentsDir>/<parentSessionId>/<agentId>/`
 *   而 profile 在 `<agentsDir>/*.md`，深一层目录不会被当成 profile，
 *   因为发现只扫第一层的 `*.md` 文件）；
 * - 项目级：`<rootPath>/.zcode/agents/*.md`（照 ZCode
 *   `resolveWorkspaceSubagentRoot`，Vela 的 profile 同样只认 `.zcode`）。
 *
 * 状态文件：`<userData>/agents-state.json`，形状照 ZCode `agents-state.json`
 * 的 `disabledAgentIds` 子集（Vela 没有内置模型覆盖）。
 */

export interface AgentStorageOptions {
  /** 用户级 profile 目录（`<userData>/agents`）。 */
  userAgentsDir: string;
  /** 启停状态文件（`<userData>/agents-state.json`）。 */
  stateFilePath: string;
}

/** 磁盘状态（ZCode `AgentsStateFile` 的 Vela 子集）。 */
export interface AgentsStateFile {
  disabledAgentIds: string[];
  /**
   * 内置子智能体的模型覆盖（ZCode `builtInModelSelectionOverrides`）。
   * 键是内置名（`general-purpose` / `Explore`），值为模型选择。
   */
  builtInModelSelectionOverrides: Record<string, ModelSelection>;
}

export function emptyAgentsState(): AgentsStateFile {
  return { disabledAgentIds: [], builtInModelSelectionOverrides: {} };
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * 第一层 `*.md`（ZCode `collectAgentMarkdownPaths` 的非递归分支）。
 *
 * 自定义 profile 只支持第一层：子目录里的 Markdown 不当作 profile，
 * 这样输出目录（`<parentSessionId>/<agentId>/metadata.json` 等）不会被误读。
 */
export async function collectAgentMarkdownPaths(rootPath: string): Promise<string[]> {
  if (!(await exists(rootPath))) return [];
  const rootStat = await stat(rootPath).catch(() => undefined);
  if (!rootStat?.isDirectory()) return [];

  const entries = await readdir(rootPath, { withFileTypes: true }).catch(
    () => [],
  );
  const result: string[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!/\.(md|markdown)$/iu.test(entry.name)) continue;
    result.push(join(rootPath, entry.name));
  }
  return result.sort((left, right) => left.localeCompare(right));
}

/** 扫描一个作用域根下的全部 profile（ZCode `discoverFileAgents` 的循环体）。 */
export async function discoverAgentsUnderRoot(params: {
  rootPath: string;
  scope: AgentScope;
  projectPath?: string;
  diagnostics: AgentDiagnostic[];
}): Promise<AgentSummary[]> {
  const agents: AgentSummary[] = [];
  for (const agentPath of await collectAgentMarkdownPaths(params.rootPath)) {
    try {
      const markdown = await readFile(agentPath, "utf-8");
      const parsed = parseSubagentMarkdown({
        content: markdown,
        path: agentPath,
        scope: params.scope,
      });
      if (parsed.diagnostic) {
        params.diagnostics.push(parsed.diagnostic);
        continue;
      }
      if (!parsed.agent) continue;
      agents.push({
        ...parsed.agent,
        ...(params.scope === "workspace" && params.projectPath !== undefined
          ? { projectPath: params.projectPath }
          : {}),
      });
    } catch {
      params.diagnostics.push({
        code: "agent_read_failed",
        message: `Failed to read agent Markdown: ${agentPath}`,
        path: agentPath,
      });
    }
  }
  return agents;
}

/** 读启停状态：文件缺失 / JSON 非法都退回空状态（ZCode 同容忍度）。 */
export async function readAgentsState(
  stateFilePath: string,
): Promise<AgentsStateFile> {
  try {
    const raw = await readFile(stateFilePath, "utf-8");
    const parsed = JSON.parse(raw) as {
      disabledAgentIds?: unknown;
      builtInModelSelectionOverrides?: unknown;
    };
    return {
      disabledAgentIds: Array.isArray(parsed.disabledAgentIds)
        ? parsed.disabledAgentIds.filter(
            (id): id is string => typeof id === "string" && id.trim().length > 0,
          )
        : [],
      builtInModelSelectionOverrides: normalizeOverrides(
        parsed.builtInModelSelectionOverrides,
      ),
    };
  } catch {
    return emptyAgentsState();
  }
}

/** 只保留形状合法的覆盖项（ZCode `normalizeBuiltInSelectionOverrides` 同职责）。 */
function normalizeOverrides(value: unknown): Record<string, ModelSelection> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const result: Record<string, ModelSelection> = {};
  for (const [key, candidate] of Object.entries(value)) {
    if (typeof candidate !== "object" || candidate === null) continue;
    const record = candidate as { providerId?: unknown; modelId?: unknown; options?: unknown };
    if (typeof record.providerId !== "string" || !record.providerId.trim()) continue;
    if (typeof record.modelId !== "string" || !record.modelId.trim()) continue;
    const base = {
      providerId: record.providerId.trim(),
      modelId: record.modelId.trim(),
    };
    const selection = modelSelectionSchema.safeParse(record.options ? { ...base, options: record.options } : base);
    result[key] = selection.success ? selection.data : base;
  }
  return result;
}

/**
 * 写启停状态。
 *
 * 与技能状态不同，这里没有"别人的字段"要保护，但仍然走临时文件 + rename：
 * 写入中途崩溃留下半截 JSON 会让下一次读取退回"全部启用"，
 * 用户刚禁用的 agent 会悄悄复活。
 */
export async function writeAgentsState(
  stateFilePath: string,
  state: AgentsStateFile,
): Promise<void> {
  await mkdir(dirname(stateFilePath), { recursive: true });
  const tempPath = `${stateFilePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(tempPath, `${JSON.stringify(state, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
    await rename(tempPath, stateFilePath);
  } finally {
    await rm(tempPath, { force: true });
  }
}

/** 把启停状态套到清单上：只有用户可编辑的 profile 才可能被禁用。 */export function attachAgentEnabledState(
  agents: readonly AgentSummary[],
  state: AgentsStateFile,
): AgentSummary[] {
  const disabled = new Set(state.disabledAgentIds);
  return agents.map((agent) => ({
    ...agent,
    enabled: agent.scope === "built-in" ? true : !disabled.has(agent.id),
  }));
}

/**
 * 运行期优先级去重（ZCode `applyRuntimePrecedence`）：
 * 同名 profile 后者覆盖前者，顺序 = 内置 → 用户 → 项目。
 */
export function applyAgentRuntimePrecedence(
  agents: readonly AgentSummary[],
): AgentSummary[] {
  const byName = new Map<string, AgentSummary>();
  for (const agent of agents) byName.set(agent.name, agent);
  return [...byName.values()];
}

/** 内置 profile 的稳定 id（与 `parseSubagentMarkdown` 的 `source:scope:name` 同规则）。 */
export function builtInAgentId(name: string): string {
  return createAgentStateId({ name, scope: "built-in", source: "built-in" });
}
