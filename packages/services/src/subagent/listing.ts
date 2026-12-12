import type { AgentListingProfile, WireConversationRow } from "@vela/shared";
import { collectAgentListing } from "@vela/shared";
import type { ServiceLogger } from "../service-logger.js";

/**
 * Agent 类型清单公告（ZCode `subagent/listing.ts` 的运行时对应物）。
 *
 * 与技能清单公告同构（`skills/announcement.ts`）：每轮历史截取之后，
 * 比对"已公告过的类型"和"当前可用类型"，只把新增的类型写进一条
 * `systemReminder` 行；删除只通知模型（ZCode 同语义），不阻塞任何东西。
 *
 * 为什么公告而不是塞进 system prompt：system prompt 每轮重发会烧 token，
 * 且类型清单属于"随配置变化的事实"；写成行只在变化时追加一次，
 * 之后自然留在历史里（ZCode 的 attachment 也是同一思路）。
 */

export interface AgentListingAnnouncerDeps {
  /**
   * 当前可用的 agent 类型（运行期快照：内置 + 用户 + 项目，只含启用项）。
   *
   * 可返回 Promise：公告在开轮收集阶段 await 它（ZCode 同为快照读）；
   * 读盘失败按空清单处理并 warn，不阻塞用户消息（与技能公告同一容忍度）。
   */
  listProfiles(workspacePath: string | null): Promise<readonly AgentListingProfile[]> | readonly AgentListingProfile[];
  logger: ServiceLogger;
}

export interface AgentListingAnnouncement {
  text: string;
  agentListingDelta: NonNullable<
    ReturnType<typeof collectAgentListing>
  >["agentListingDelta"];
}

/**
 * 返回本轮要追加的公告；`undefined` 表示不追加。
 *
 * `hasAgentTool` 由调用方给（ZCode 同判据：工具表里没有 `Agent` 就不公告，
 * 否则模型会看到一份用不了的清单）。
 */
export function buildAgentListingAnnouncement(
  input: {
    rows: readonly WireConversationRow[];
    profiles: readonly AgentListingProfile[];
    hasAgentTool: boolean;
  },
): AgentListingAnnouncement | undefined {
  const announcement = collectAgentListing(input);
  if (!announcement) return undefined;
  return {
    text: announcement.text,
    agentListingDelta: announcement.agentListingDelta,
  };
}

/** 落行回调（形状与技能公告的 append 一致：runtime 提供写到哪里）。 */
export type AgentListingAppend = (
  sessionId: string,
  turnId: string,
  announcement: AgentListingAnnouncement,
) => void;

export type AgentListingAnnouncer = (
  sessionId: string,
  turnId: string,
  rows: readonly WireConversationRow[],
  hasAgentTool: boolean,
  /**
   * 当前会话的工作区根路径（动态 profile 按项目发现所需）。
   * 缺席（旧调用方/测试）时按 null 读盘，只含内置 + 用户 profile。
   */
  workspacePath?: string | null,
) => Promise<void>;

export type AgentListingAnnouncerFactory = (
  append: AgentListingAppend,
) => AgentListingAnnouncer;

/**
 * 装配 runtime 侧的公告钩子。
 *
 * 返回 `undefined` 表示"该 Host 不发公告"（没有子代理端口时）。
 * 失败只记 warn：清单读取是纯内存操作，但公告写入失败不应阻塞用户消息
 * （与技能公告同一容忍度）。
 */
export function createRuntimeAgentListingAnnouncer(input: {
  subagentEnabled: boolean;
  listProfiles: AgentListingAnnouncerDeps["listProfiles"];
  logger: ServiceLogger;
}): AgentListingAnnouncerFactory | undefined {
  if (!input.subagentEnabled) return undefined;
  return (append) => async (sessionId, turnId, rows, hasAgentTool, workspacePath) => {
    try {
      const profiles = await input.listProfiles(workspacePath ?? null);
      const announcement = buildAgentListingAnnouncement({
        rows,
        profiles,
        hasAgentTool,
      });
      if (announcement) append(sessionId, turnId, announcement);
    } catch (error) {
      input.logger.warn("agent listing announcement failed", {
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };
}
