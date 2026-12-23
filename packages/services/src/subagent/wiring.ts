import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentProfile } from "./profiles.js";
import type { ISubagentsService } from "./contract.js";
import { createSubagentsService, type PluginAgentRootGroup } from "./agents-service.js";
import { toRuntimeAgentProfile } from "./profiles.js";

/**
 * 子代理相关服务的装配。
 *
 * 从 `host.ts` 抽出（那里触到 600 行上限）。抽出的都是"如何把 profile
 * 发现接到 runner 上"的装配知识，与 Host 的其余职责无关。
 *
 * 目录分工逐条照 ZCode：
 * - 用户 profile 在 `~/.zcode/agents`（`resolveUserSubagentRoot`）；
 * - 启停状态在 `~/.zcode/v2/agents-state.json`（`resolveSubagentStateFile`）；
 * - 子代理输出在 `<tmpdir>/vela-agents`（`resolveAgentOutputRootDir`）。
 *
 * 为什么三者分开：ZCode 明确区分"用户配置"与"运行期产物"，输出目录是
 * 临时产物且可能很大，混进配置目录会让备份/同步把它一起搬走。
 */
export interface SubagentWiringInput {
  /** 用户主目录（可被测试指向临时目录）。 */
  homeDirectory?: string;
  workspaceRoots?: () => string[];
  /** 启用插件的 agent 目录投影（Host 插件服务注入）。 */
  pluginAgentRoots?: () => Promise<PluginAgentRootGroup[]>;
}

export interface SubagentWiring {
  service: ISubagentsService;
  userAgentsDir: string;
  stateFilePath: string;
  /**
   * 运行期 profile 来源（内置 + 用户 + 项目，只含启用项）。
   *
   * 设置页禁用的 profile 不能再被 `subagent_type` 选中，否则 UI 说关、
   * 模型还能派（ZCode `AgentDefinitionsSnapshot.activeAgents` 同约束）。
   */
  listRuntimeProfiles(workspacePath: string | null): Promise<readonly AgentProfile[]>;
}

export function createSubagentWiring(input: SubagentWiringInput = {}): SubagentWiring {
  const homeDirectory = input.homeDirectory ?? homedir();
  const userAgentsDir = join(homeDirectory, ".zcode", "agents");
  const stateFilePath = join(homeDirectory, ".zcode", "v2", "agents-state.json");
  const service = createSubagentsService({
    userAgentsDir,
    stateFilePath,
    workspaceRoots: input.workspaceRoots,
    ...(input.pluginAgentRoots ? { pluginAgentRoots: input.pluginAgentRoots } : {}),
  });
  return {
    service,
    userAgentsDir,
    stateFilePath,
    async listRuntimeProfiles(workspacePath) {
      const result = await service.list({ workspacePath: workspacePath ?? "" });
      return result.agents.flatMap((agent) => {
        const profile = toRuntimeAgentProfile(agent);
        return profile ? [profile] : [];
      });
    },
  };
}
