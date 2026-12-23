import { lstat, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, join, relative } from "node:path";
import {
  AGENT_TYPE,
  assertNotBuiltInName,
  parseSubagentMarkdown,
  serializeSubagentMarkdown,
  validateUserAgentConfig,
  type AgentCreateParams,
  type AgentDeleteParams,
  type AgentDiagnostic,
  type AgentSummary,
  type AgentUpdateParams,
  type AgentsCapability,
  type AgentsListResult,
  type BuiltInSubagentName,
  type ModelSelection,
  type SubAgentConfig,
} from "@vela/shared";
import { createServiceLogger } from "../service-logger.js";
import type { ISubagentsService } from "./contract.js";
import { listAgentProfiles } from "./profiles.js";
import {
  applyAgentRuntimePrecedence,
  attachAgentEnabledState,
  builtInAgentId,
  discoverAgentsUnderRoot,
  readAgentsState,
  writeAgentsState,
  type AgentStorageOptions,
  type AgentsStateFile,
} from "./storage.js";

/**
 * 子智能体设置服务（ZCode `createSubagentsService` 的 Vela 子集）。
 *
 * 对齐的部分：
 * - 三个作用域：内置（常量）、用户（`<userData>/agents`）、项目（`<root>/.zcode/agents`）；
 * - `list` 返回运行期清单（同名后者覆盖）+ 用户可编辑条目 + 能力位 + 诊断；
 * - `setEnabled` 写 `agents-state.json`（照 ZCode：只记禁用，启用即删键）；
 * - `createAgent` / `updateAgent` / `deleteAgent` 写 Markdown 文件，
 *   写前先解析一遍再落盘（序列化回归不能把坏 profile 写出去）；
 * - 重命名时把旧的禁用记录迁到新 id（ZCode `migrateDisabledAgentId`）。
 *
 * 偏离（ZCode 有、Vela 不做）：
 * - 无插件作用域、无 `getPrimaryUserAgentsDirectory`
 *   （没有"在文件管理器中打开"入口需要它）；
 * - `list` 不接收 `provider` / `mode`：Vela 只有一个 provider，
 *   设置页也只有一种视图（没有"仅用户作用域"的远端同步场景）；
 * - 内置模型的 per-type 覆盖直接保存含 `options.reasoningLevel` 的
 *   `ModelSelection`（照 ZCode 新版单一 selection map；旧双 map 仅用于版本
 *   回滚迁移，Vela 从未写过，无需保留）。
 */

const logger = createServiceLogger("vela-subagents");

const BUILT_IN_DESCRIPTIONS: Record<string, string> = {
  [AGENT_TYPE.GeneralPurpose]:
    "General-purpose agent for researching complex questions, searching for code, and executing multi-step tasks.",
  [AGENT_TYPE.Explore]: "Read-only search agent for broad fan-out searches.",
};

const BUILT_IN_COLORS: Record<string, AgentSummary["color"]> = {
  [AGENT_TYPE.GeneralPurpose]: "blue",
  [AGENT_TYPE.Explore]: "cyan",
};

/** 内置 profile 投影成 AgentSummary（ZCode `createBuiltInAgents` 的 Vela 子集）。 */
export function createBuiltInAgents(
  overrides: Record<string, ModelSelection> = {},
): AgentSummary[] {
  return listAgentProfiles().map((profile) => ({
    id: builtInAgentId(profile.name),
    name: profile.name,
    description: BUILT_IN_DESCRIPTIONS[profile.name] ?? profile.description,
    systemPrompt: profile.systemPrompt,
    ...(BUILT_IN_COLORS[profile.name]
      ? { color: BUILT_IN_COLORS[profile.name] }
      : {}),
    tools: [...profile.tools],
    injectAgentsMd: profile.name === AGENT_TYPE.GeneralPurpose,
    // 模型覆盖随行下发，UI 的行内下拉据此显示当前选择（ZCode `modelSelection` 同职责）。
    ...(overrides[profile.name] ? { modelSelection: overrides[profile.name] } : {}),
    path: `built-in:${profile.name}`,
    scope: "built-in" as const,
    source: "built-in" as const,
    enabled: true,
    readOnly: true,
  }));
}

/** 项目级 profile 根目录（照 ZCode `resolveWorkspaceSubagentRoot`）。 */
export function resolveWorkspaceAgentsDir(workspacePath: string): string {
  return join(workspacePath, ".zcode", "agents");
}

export interface PluginAgentRootGroup {
  pluginId: string;
  pluginName: string;
  rootPaths: string[];
}

export interface SubagentsServiceDeps extends AgentStorageOptions {
  workspaceRoots?: () => string[];
  /** 启用插件的 agent 目录投影（由 Host 插件服务注入；只读运行期发现）。 */
  pluginAgentRoots?: () => Promise<PluginAgentRootGroup[]>;
}

interface DiscoveredPluginAgent {
  bareName: string;
  agent: AgentSummary;
}

/**
 * 插件贡献的 agent 只读发现（照 ZCode `discoverPluginAgents` 子集）。
 *
 * 插件根已由 Host 插件服务按启用态投影好（`pluginAgentRoots`）；这里只把
 * 每个 Markdown 解析成规范名 `<plugin-name>:<agent>`、稳定 id
 * `plugin:<pluginId>:<agent>` 与 `source: "plugin"` 的只读 AgentSummary。
 * 文件读写失败只记诊断，不影响其它 profile。
 */
async function discoverPluginAgents(
  deps: SubagentsServiceDeps,
  diagnostics: AgentDiagnostic[],
): Promise<DiscoveredPluginAgent[]> {
  if (!deps.pluginAgentRoots) return [];
  let groups: PluginAgentRootGroup[];
  try {
    groups = await deps.pluginAgentRoots();
  } catch {
    return [];
  }
  const items: DiscoveredPluginAgent[] = [];
  for (const group of groups) {
    for (const rootPath of group.rootPaths) {
      const agents = await discoverAgentsUnderRoot({
        rootPath,
        scope: "user",
        diagnostics,
      });
      for (const agent of agents) {
        items.push({
          bareName: agent.name,
          agent: {
            ...agent,
            id: `plugin:${group.pluginId}:${agent.name.toLowerCase()}`,
            name: `${group.pluginName}:${agent.name}`,
            source: "plugin",
            readOnly: true,
            pluginId: group.pluginId,
            pluginName: group.pluginName,
          },
        });
      }
    }
  }
  return items.sort((left, right) => left.agent.name.localeCompare(right.agent.name));
}

export function createSubagentsService(
  deps: SubagentsServiceDeps,
): ISubagentsService {
  // 写操作串行化（ZCode `mutate` 同语义）：两次保存同时到达时，
  // 后一次必须看到前一次写完的状态，否则启用/禁用会互相覆盖。
  let writeQueue: Promise<unknown> = Promise.resolve();
  function mutate<T>(run: () => Promise<T>): Promise<T> {
    const queued = writeQueue.then(run, run);
    writeQueue = queued.catch(() => undefined);
    return queued;
  }

  async function list(params: {
    workspacePath: string;
  }): Promise<AgentsListResult> {
    const capability: AgentsCapability = { userScopeAvailable: true };
    const diagnostics: AgentDiagnostic[] = [];

    // 状态要先读：内置项的模型覆盖随清单下发。
    const state = await readAgentsState(deps.stateFilePath);
    const builtInAgents = createBuiltInAgents(state.builtInModelSelectionOverrides);
    const userAgents = (
      await discoverAgentsUnderRoot({
        rootPath: deps.userAgentsDir,
        scope: "user",
        diagnostics,
      })
    ).sort((left, right) => left.name.localeCompare(right.name));
    const workspaceAgents = params.workspacePath.trim()
      ? (
          await discoverAgentsUnderRoot({
            rootPath: resolveWorkspaceAgentsDir(params.workspacePath),
            scope: "workspace",
            projectPath: params.workspacePath,
            diagnostics,
          })
        ).sort((left, right) => left.name.localeCompare(right.name))
      : [];
    const pluginDiscovery = await discoverPluginAgents(deps, diagnostics);

    // 插件规范名（<plugin-name>:<agent>）始终进入运行期；裸名只在无冲突时
    // 作为同一文件的调用别名暴露（ZCode plugin-bundled agents 同规则），
    // 设置页只展示 `pluginAgents`（一文件一条）避免重复行。
    const reservedNames = new Set([
      ...builtInAgents.map((agent) => agent.name),
      ...userAgents.map((agent) => agent.name),
      ...workspaceAgents.map((agent) => agent.name),
    ]);
    const bareCounts = new Map<string, number>();
    for (const item of pluginDiscovery) {
      bareCounts.set(item.bareName, (bareCounts.get(item.bareName) ?? 0) + 1);
    }
    const pluginRuntimeAgents: AgentSummary[] = [];
    for (const item of pluginDiscovery) {
      pluginRuntimeAgents.push(item.agent);
      if (bareCounts.get(item.bareName) === 1 && !reservedNames.has(item.bareName)) {
        pluginRuntimeAgents.push({
          ...item.agent,
          id: `plugin:${item.agent.pluginId}:alias:${item.bareName.toLowerCase()}`,
          name: item.bareName,
        });
      }
    }

    const agents = attachAgentEnabledState(
      applyAgentRuntimePrecedence([
        ...builtInAgents,
        ...userAgents,
        ...workspaceAgents,
        ...pluginRuntimeAgents,
      ]),
      state,
    );

    return {
      agents,
      userAgents: agents.filter(
        (agent) => agent.source === "user" && agent.scope === "user",
      ),
      pluginAgents: attachAgentEnabledState(
        pluginDiscovery.map((item) => item.agent),
        state,
      ),
      capability,
      diagnostics,
    };
  }

  async function setEnabled(params: {
    agentId: string;
    enabled: boolean;
  }): Promise<{ ok: true }> {
    await mutate(async () => {
      const state = await readAgentsState(deps.stateFilePath);
      const next = new Set(state.disabledAgentIds);
      if (params.enabled) next.delete(params.agentId);
      else next.add(params.agentId);
      await writeAgentsState(deps.stateFilePath, {
        ...state,
        disabledAgentIds: [...next].sort(),
      });
    });
    return { ok: true };
  }

  async function setBuiltInModelOverride(params: {
    agentName: BuiltInSubagentName;
    modelSelection?: ModelSelection;
  }): Promise<{ ok: true }> {
    await mutate(async () => {
      const state = await readAgentsState(deps.stateFilePath);
      const overrides = { ...state.builtInModelSelectionOverrides };
      // 缺席 = 回到「继承默认」：删键，不写 undefined（ZCode 同语义）。
      if (params.modelSelection) overrides[params.agentName] = params.modelSelection;
      else delete overrides[params.agentName];
      await writeAgentsState(deps.stateFilePath, {
        ...state,
        builtInModelSelectionOverrides: overrides,
      });
    });
    return { ok: true };
  }

  async function resolveAgentDir(
    scope: "user" | "workspace",
    workspacePath: string | undefined,
  ): Promise<string> {
    let dir = deps.userAgentsDir;
    if (scope === "workspace") {
      const value = workspacePath?.trim();
      if (!value) throw new Error("Workspace path is required for workspace subagents");
      if (deps.workspaceRoots && !deps.workspaceRoots().some((root) => relative(root, value) === "")) {
        throw new Error("Unknown workspace for agent profile");
      }
      dir = resolveWorkspaceAgentsDir(value);
    }
    for (const path of [dirname(dir), dir]) {
      const entry = await lstat(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      });
      if (entry && !entry.isDirectory()) throw new Error("Invalid agent profile directory");
    }
    return dir;
  }

  async function findEditableAgent(
    agentId: string, scope: "user" | "workspace", dir: string, expectedPath?: string,
  ): Promise<AgentSummary> {
    const agents = await discoverAgentsUnderRoot({ rootPath: dir, scope, diagnostics: [] });
    const matches = agents.filter((agent) =>
      agent.id === agentId && !agent.readOnly &&
      (expectedPath === undefined || relative(agent.path, expectedPath) === ""),
    );
    if (matches.length !== 1) throw new Error("Agent profile does not match its scope or identity");
    return matches[0]!;
  }

  async function createAgent(
    params: AgentCreateParams,
  ): Promise<{ agent: AgentSummary }> {
    return mutate(async () => {
      validateUserAgentConfig(params.config);
      assertNotBuiltInName(params.config.name);
      const scope = params.scope ?? "user";
      const dir = await resolveAgentDir(scope, params.workspacePath);
      const filePath = join(dir, `${params.config.name.trim().toLowerCase()}.md`);
      await mkdir(dir, { recursive: true });
      const content = serializeSubagentMarkdown(normalizeConfig(params.config));
      const agent = parseSaved(content, filePath, scope, params.workspacePath);
      // `wx`：并发创建同名文件时第二次失败，而不是静默覆盖。
      await writeFile(filePath, content, { encoding: "utf-8", flag: "wx" });
      logger.info("agent created", { path: filePath, scope });
      return { agent };
    });
  }

  async function updateAgent(
    params: AgentUpdateParams,
  ): Promise<{ agent: AgentSummary }> {
    return mutate(async () => {
      validateUserAgentConfig(params.config);
      assertNotBuiltInName(params.config.name);
      const scope = params.scope ?? "user";
      const dir = await resolveAgentDir(scope, params.workspacePath);
      const previous = await findEditableAgent(params.agentId, scope, dir, params.oldFilePath);
      const newName = params.config.name.trim().toLowerCase();
      const filePath = previous.name.toLowerCase() === newName
        ? previous.path : join(dir, newName + ".md");
      const content = serializeSubagentMarkdown(normalizeConfig(params.config));
      const agent = parseSaved(content, filePath, scope, params.workspacePath);
      // 先解析再覆盖：serializer 回归时不能破坏已有用户 agent。
      if (relative(previous.path, filePath) === "") {
        const temp = join(dir, randomUUID() + ".tmp");
        await writeFile(temp, content, { flag: "wx", encoding: "utf8" });
        try {
          await rename(temp, previous.path);
        } finally {
          await rm(temp, { force: true });
        }
      } else {
        await writeFile(filePath, content, { flag: "wx", encoding: "utf8" });
        let previousState: AgentsStateFile | undefined;
        try {
          previousState = await mutateDisabledAgentId(deps.stateFilePath, previous.id, agent.id);
          await rm(previous.path);
        } catch (error) {
          await rm(filePath, { force: true });
          if (previousState) await writeAgentsState(deps.stateFilePath, previousState);
          throw error;
        }
      }
      logger.info("agent updated", { path: filePath, scope });
      return { agent };
    });
  }

  async function deleteAgent(params: AgentDeleteParams): Promise<{ ok: true }> {
    await mutate(async () => {
      // 旧客户端只提供路径。只与 Host 已登记项目的配置目录匹配，再按清单确认身份。
      const parent = dirname(params.filePath);
      const workspace = deps.workspaceRoots?.().find((root) =>
        relative(resolveWorkspaceAgentsDir(root), parent) === "",
      ) ?? params.workspacePath;
      const scope = relative(deps.userAgentsDir, parent) === "" ? "user" : "workspace";
      const dir = await resolveAgentDir(scope, workspace);
      const agent = await findEditableAgent(params.agentId, scope, dir, params.filePath);
      const previousState = await mutateDisabledAgentId(deps.stateFilePath, agent.id);
      try {
        await rm(agent.path);
      } catch (error) {
        if (previousState) await writeAgentsState(deps.stateFilePath, previousState);
        throw error;
      }
      logger.info("agent deleted", { path: params.filePath });
    });
    return { ok: true };
  }

  return {
    list,
    setEnabled,
    setBuiltInModelOverride,
    createAgent,
    updateAgent,
    deleteAgent,
  };
}

function normalizeConfig(config: SubAgentConfig): SubAgentConfig {
  return {
    ...config,
    name: config.name.trim(),
    description: config.description.trim(),
    systemPrompt: config.systemPrompt.trim(),
  };
}

function parseSaved(
  content: string,
  path: string,
  scope: "user" | "workspace",
  workspacePath?: string,
): AgentSummary {
  const parsed = parseSubagentMarkdown({ content, path, scope });
  if (parsed.diagnostic || !parsed.agent) {
    throw new Error(parsed.diagnostic?.message ?? `Failed to parse saved agent: ${path}`);
  }
  return {
    ...parsed.agent,
    ...(scope === "workspace" && workspacePath !== undefined
      ? { projectPath: workspacePath }
      : {}),
  };
}

/** 重命名后把旧 id 的禁用记录迁到新 id（ZCode `migrateDisabledAgentId`）。 */
async function mutateDisabledAgentId(
  stateFilePath: string,
  previousAgentId: string,
  nextAgentId?: string,
): Promise<AgentsStateFile | undefined> {
  if (previousAgentId === nextAgentId) return;
  const state = await readAgentsState(stateFilePath);
  const disabled = new Set(state.disabledAgentIds);
  if (!disabled.has(previousAgentId)) return;
  disabled.delete(previousAgentId);
  if (nextAgentId) disabled.add(nextAgentId);
  await writeAgentsState(stateFilePath, {
    ...state,
    disabledAgentIds: [...disabled].sort(),
  });
  return state;
}
