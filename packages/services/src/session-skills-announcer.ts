import type { WireConversationRow } from "@vela/shared";
import type { SessionFramePublisher } from "./session-frame-publisher.js";
import { projectSystemReminderRow } from "./session-snapshot.js";
import {
  createRuntimeSkillsAnnouncer,
  type SkillsListingAnnouncer,
  type SkillsListingAnnouncerFactory,
} from "./skills/announcement.js";
import {
  createRuntimeAgentListingAnnouncer,
  type AgentListingAnnouncer,
  type AgentListingAnnouncerFactory,
} from "./subagent/listing.js";
import type { ServiceLogger } from "./service-logger.js";

/**
 * 技能清单公告的运行时所有者。
 *
 * 与 `SessionCompactor` 同构（同职责拆分原因）：runtime 不该知道技能发现，
 * 只该在"开始新一轮之前"调用它。把字段、绑定、调用条件收在一个类里，
 * runtime 只剩 `await this.skillsAnnouncer?.beforeTurn(...)` 一处。
 *
 * ZCode 的对应物是 `runtime/methods/context-refresh.ts` 的
 * `appendRuntimeSkillsAnnouncement` + runtime 自己持 `persistAnnouncements`；
 * 这里等价于把两者合成一个对象，调用时机仍是 turn 请求收集阶段。
 */
export class SessionSkillsAnnouncer {
  private readonly announcer: SkillsListingAnnouncer | undefined;

  constructor(
    factory: SkillsListingAnnouncerFactory | undefined,
    frames: SessionFramePublisher,
  ) {
    this.announcer = factory?.((sessionId, turnId, row) =>
      frames.appendRow(sessionId, turnId, projectSystemReminderRow(row)),
    );
  }

  /**
   * 在历史截取之后、本轮请求之前调用。
   *
   * 公告行落库后由**下一轮**截取历史带进 provider 输入；本轮不再临时拼接，
   * 因此同一份列表不会在一个 turn 里出现两次（ZCode 同语义）。
   */
  async afterHistoryCaptured(
    sessionId: string,
    turnId: string,
    rows: readonly WireConversationRow[],
  ): Promise<void> {
    await this.announcer?.(sessionId, turnId, rows);
  }
}

/**
 * Agent 类型清单公告的运行时所有者（ZCode `subagent/listing.ts` 的调用侧）。
 *
 * 与技能公告同一时机、同一落行形状（`systemReminder` 行）。
 * profile 清单是运行期快照（内置 + 用户 + 项目，含读盘）：快照在开轮收集阶段
 * 异步读（ZCode `AgentDefinitionsSnapshot.activeAgents` 同思路），审计 TOP 1
 * 修复前只用内建常量，用户自定义 profile 模型看不到、建了用不了。
 */
export class SessionAgentListingAnnouncer {
  private readonly announcer: AgentListingAnnouncer | undefined;

  constructor(
    factory: AgentListingAnnouncerFactory | undefined,
    logger: ServiceLogger,
    frames: SessionFramePublisher,
  ) {
    this.announcer = factory?.((sessionId, turnId, announcement) =>
      frames.appendRow(sessionId, turnId, projectSystemReminderRow(announcement)),
    );
    // logger 只用于构造侧装配；announcer 内部已自带失败容忍。
    void logger;
  }

  async afterHistoryCaptured(
    sessionId: string,
    turnId: string,
    rows: readonly WireConversationRow[],
    hasAgentTool: boolean,
    workspacePath: string | null,
  ): Promise<void> {
    await this.announcer?.(sessionId, turnId, rows, hasAgentTool, workspacePath);
  }
}
