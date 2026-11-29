import type { WireConversationRow } from "@vela/shared";
import { planSkillsListing } from "./listing.js";
import type { ServiceLogger } from "../service-logger.js";

/**
 * 技能清单公告：决定"这条会话这轮要不要追加一条 `systemReminder` 行"。
 *
 * 从 SessionRuntime 抽出来是因为它是一组**纯决策**（读历史指纹 → 算增量 →
 * 给出要写入的行载荷），只有"谁提供技能列表"是外部依赖。
 *
 * 对齐 ZCode `appendRuntimeSkillsAnnouncement`（`context-refresh.ts:359-367`）：
 * 收集与写入分两步，写入由调用方（runtime）完成——公告行必须与用户行同源
 * 落库，否则客户端会在两帧之间看到"有一轮没有用户输入"。
 */

export interface SkillsListingAnnouncementDeps {
  /** 当前工作目录下已启用技能（名字 + 描述 + SKILL.md 路径）。 */
  listSkills(
    rootPath: string,
  ): Promise<Array<{ name: string; description: string; path: string }>>;
}

export interface SkillsListingAnnouncementInput {
  rows: readonly WireConversationRow[];
  rootPath: string;
}

export interface SkillsListingAnnouncementResult {
  text: string;
  skillsListingDelta: {
    names: string[];
    fingerprints: string[];
  };
}

/**
 * 返回本轮要追加的公告；`undefined` 表示不追加。
 *
 * 边界照 ZCode `listing.ts:27-28`：没有技能、或没有 `Skill` 工具时不发。
 * 调用方只在注入了 `SkillPort` 时调用本函数，因此"有没有工具"恒为 true。
 */
export async function buildSkillsListingAnnouncement(
  deps: SkillsListingAnnouncementDeps,
  input: SkillsListingAnnouncementInput,
): Promise<SkillsListingAnnouncementResult | undefined> {
  const announcement = planSkillsListing({
    rows: input.rows,
    hasSkillTool: true,
    skills: await deps.listSkills(input.rootPath),
  });
  if (!announcement) return undefined;
  return {
    text: announcement.content,
    skillsListingDelta: announcement.delta,
  };
}

export interface AnnounceSkillsListingDeps {
  /** 当前工作目录下已启用技能。 */
  listSkills(
    rootPath: string,
  ): Promise<Array<{ name: string; description: string; path: string }>>;
  /** 会话所属项目根目录（解析失败返回 null 即不发）。 */
  resolveRootPath(sessionId: string): string | null;
  logger: ServiceLogger;
}

/**
 * 收集并写行（ZCode `appendRuntimeSkillsAnnouncement` 的完整对应物）。
 *
 * 抽在模块里而不是 runtime 私有方法：runtime 已在上限边缘，而这整段
 * 是"读历史 → 算增量 → 追加一行"的自足流程，只有 `append` 是外部能力。
 *
 * **失败只记 warn**：技能目录不可读（权限 / 临时消失）不应阻塞用户消息。
 */
export async function announceSkillsListing(
  deps: AnnounceSkillsListingDeps,
  input: {
    sessionId: string;
    rows: readonly WireConversationRow[];
    append(announcement: SkillsListingAnnouncementResult): void;
  },
): Promise<void> {
  const rootPath = deps.resolveRootPath(input.sessionId);
  if (!rootPath) return;
  try {
    const announcement = await buildSkillsListingAnnouncement(
      { listSkills: deps.listSkills },
      { rows: input.rows, rootPath },
    );
    if (!announcement) return;
    input.append(announcement);
  } catch (error) {
    deps.logger.warn("skills listing announcement failed", {
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

export type SkillsListingAnnouncer = (
  sessionId: string,
  turnId: string,
  rows: readonly WireConversationRow[],
) => Promise<void>;

/** 落行回调：runtime 在构造时把自己的 `frames.appendRow` 包成这个形状传进来。 */
export type SkillsListingAppend = (
  sessionId: string,
  turnId: string,
  row: SkillsListingAnnouncementResult,
) => void;

/**
 * 公告钩子工厂：装配层提供"公告什么"，runtime 提供"写到哪里"。
 *
 * 拆成工厂而不是直接传 announcer：装配期还没有 frames（它在 runtime 里），
 * 而 announcer 必须拿到 append 才能工作。工厂让两边各持一半。
 */
export type SkillsListingAnnouncerFactory = (
  append: SkillsListingAppend,
) => SkillsListingAnnouncer;

/** 落行的最小能力（runtime 的 `frames.appendRow` 子集）。 */
export interface SkillsReminderSink {
  appendRow(
    sessionId: string,
    turnId: string,
    row: {
      kind: "systemReminder";
      source: "skills_listing";
      text: string;
      skillsListingDelta: SkillsListingAnnouncementResult["skillsListingDelta"];
    },
  ): void;
}

/**
 * 装配 runtime 侧公告钩子工厂。
 *
 * 返回 `undefined` 表示"该 Host 不发公告"（未注入技能端口 / 未提供列表读取器）。
 *
 * 为什么返回**工厂**：装配期 disk 侧信息（技能列表、根目录）已齐，但
 * `frames` 在 runtime 内部。工厂让两边各持一半——装配层给"公告什么"，
 * runtime 给"写到哪里"（ZCode 也是 runtime 持有 `persistAnnouncements`）。
 */
export function createRuntimeSkillsAnnouncer(input: {
  skillPortEnabled: boolean;
  listSkills?: (
    rootPath: string,
  ) => Promise<Array<{ name: string; description: string; path: string }>>;
  logger: ServiceLogger;
  resolveRootPath: (sessionId: string) => string | null;
}): SkillsListingAnnouncerFactory | undefined {
  const listSkills = input.listSkills;
  if (!input.skillPortEnabled || !listSkills) return undefined;
  return (append) => (sessionId, turnId, rows) =>
    announceSkillsListing(
      {
        listSkills,
        logger: input.logger,
        resolveRootPath: input.resolveRootPath,
      },
      {
        sessionId,
        rows,
        append: (announcement) => append(sessionId, turnId, announcement),
      },
    );
}
