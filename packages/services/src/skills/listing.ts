import {
  collectSkillsListing,
  type SkillsListingAnnouncement,
  type WireConversationRow,
} from "@vela/shared";

/**
 * 技能清单公告的收集与历史回放（ZCode `skills/listing.ts` 的 Vela 对应物）。
 *
 * 与 ZCode 的映射关系：
 * - ZCode 把公告写进"隐藏 user 消息"，`metadata.skillsListingDelta` 存指纹，
 *   冷恢复时逐字重放原文；
 * - Vela 没有隐藏消息，用 `systemReminder` 行承载：`text` 存未包装原文，
 *   `skillsListingDelta` 存同样的指纹数组，水合时包 `<system-reminder>`。
 *
 * 增量语义逐条照抄（ZCode `listing.ts:16-20` 注释）：
 * **从有效历史回放已公告的整行指纹，当前目录里指纹没公告过的行进入本次公告。
 * 删除不通知；内容变化产生新指纹，在同一头部下重发。**
 */

/** 从历史行汇总已公告的指纹（ZCode `listing.ts:29-35`）。 */
export function collectAnnouncedSkillFingerprints(
  rows: readonly WireConversationRow[],
): Set<string> {
  const announced = new Set<string>();
  for (const row of rows) {
    if (row.kind !== "systemReminder") continue;
    if (row.source !== "skills_listing") continue;
    // 没有 delta 的旧记录不计入：升级后补一次完整列表（ZCode 同注释）。
    for (const fingerprint of row.skillsListingDelta?.fingerprints ?? []) {
      announced.add(fingerprint);
    }
  }
  return announced;
}

export interface SkillsListingInput {
  rows: readonly WireConversationRow[];
  /** 当前工作目录下已启用的技能。 */
  skills: ReadonlyArray<{
    name: string;
    description: string;
    path: string;
  }>;
  /** 本轮工具表里是否注册了 `Skill` 工具。 */
  hasSkillTool: boolean;
}

/**
 * 决定本轮是否追加一条技能清单公告。
 *
 * 返回 `undefined` 表示不追加（无技能 / 无工具 / 全部已公告）。
 */
export function planSkillsListing(
  input: SkillsListingInput,
): SkillsListingAnnouncement | undefined {
  return collectSkillsListing({
    skills: input.skills,
    announcedFingerprints: collectAnnouncedSkillFingerprints(input.rows),
    hasSkillTool: input.hasSkillTool,
  });
}
