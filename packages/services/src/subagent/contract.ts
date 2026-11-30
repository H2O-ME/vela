import {
  ServiceChannels,
  type AgentCreateParams,
  type AgentDeleteParams,
  type AgentSummary,
  type AgentUpdateParams,
  type AgentsListResult,
} from "@vela/shared";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * 子智能体服务契约（照 ZCode `packages/services/src/subagents/subagents.ts`）。
 *
 * 方法集按 Vela 能力裁剪：
 *
 * 搬：
 * - `list`：扫内置 + 用户 + 项目三个作用域，返回运行期清单与用户可编辑条目；
 * - `setEnabled`：写 `agents-state.json`（只记禁用，启用即删键）；
 * - `createAgent` / `updateAgent` / `deleteAgent`：写 Markdown 文件。
 *
 * 不搬（对应能力 Vela 没有，写了也不会生效）：
 * - `setBuiltInModelOverride` / `setPluginAgentModelOverride`：Vela 的
 *   `ModelSelection` 没有推理档位，也没有插件作用域；
 * - `getPrimaryUserAgentsDirectory`：没有任何 UI 入口需要它
 *   （"在文件管理器中打开"用的是现成的平台通道）。
 *
 * `list` 的 `workspacePath` 在 ZCode 里必填（项目级 profile 随项目变化）；
 * Vela 保留必填，未选项目时传空串表示只列内置与用户级。
 */
export interface ISubagentsService {
  list(input: { workspacePath: string }): Promise<AgentsListResult>;
  setEnabled(input: { agentId: string; enabled: boolean }): Promise<void>;
  createAgent(input: AgentCreateParams): Promise<{ agent: AgentSummary }>;
  updateAgent(input: AgentUpdateParams): Promise<{ agent: AgentSummary }>;
  deleteAgent(input: AgentDeleteParams): Promise<void>;
}

export const ISubagentsService = createServiceDescriptor<ISubagentsService>(
  ServiceChannels.Subagents,
);
