import { createHash } from "node:crypto";

/**
 * skills listing 公告的纯函数层。
 *
 * 逐条照 ZCode 三个文件移植：
 * - `apps/zcode-cli/packages/core/src/context/sections/skills.ts`（渲染与预算）
 * - `apps/zcode-cli/packages/core/src/skills/listing.ts`（增量收集与指纹）
 * - `apps/zcode-cli/packages/core/src/skills/listing-metadata.ts`（delta 校验）
 *
 * 放 `@vela/shared` 而不是 services：这些函数被"每轮请求前收集"的路径调用，
 * 且要能被单测直接覆盖。shared 无 IO —— 指纹用 `node:crypto` 的 createHash
 * 会破坏 browser-safe 约束，因此改用**纯 JS 的 SHA-256**？不：`@vela/shared`
 * 声明了"无运行时依赖"，但它已经 import 了 zod……
 *
 * 决策：**指纹实现用非加密的稳定哈希**（FNV-1a 64 位转 hex），并在此注明偏离。
 * 理由：指纹只用于"这一行是否已公告"的相等判定，不做安全用途；
 * ZCode 用 sha256 前 16 位，Vela 不需要抗碰撞的密码学强度，
 * 而把 node:crypto 引进 shared 会让 renderer bundle 解析 `node:crypto`。
 * 碰撞概率：FNV-1a 64 位在 ≤数百行规模下可忽略。
 */

/** 列表公告正文的标题行（ZCode `skills.ts:9`，逐字）。 */
export const SKILLS_LISTING_HEADING =
  "The following skills are available for use with the Skill tool:";

/** 每行描述的最大字符数（ZCode `skills.ts:8`）。 */
export const MAX_SKILL_LISTING_DESCRIPTION_CHARS = 250;

/** 公告正文预算（ZCode `skills.ts:7`），单位是 JS 字符串长度。 */
export const DEFAULT_SKILL_METADATA_BUDGET = 20_000;

/** 指纹长度（ZCode `listing.ts:14`）。 */
const FINGERPRINT_LENGTH = 16;

/** 公告只在工具表里有它时产生（ZCode `listing.ts:13`）。 */
export const SKILL_TOOL_NAME = "Skill";

/** 需要进入公告的最小技能字段集（ZCode 用完整 `SkillMetadata`）。 */
export interface SkillsListingEntry {
  name: string;
  description: string;
  /** `SKILL.md` 绝对路径。 */
  path: string;
  /**
   * 触发条件补充（ZCode `whenToUse`）。
   * Vela 的 SKILL.md frontmatter 只解析 name/description，因此恒为 undefined；
   * 保留字段让渲染与指纹逻辑与 ZCode 逐字一致，将来加解析时不必改这里。
   */
  whenToUse?: string;
  /** 插件限定名（Vela 无插件，恒为 undefined；同上）。 */
  qualifiedName?: string;
}

/** 公告的持久化增量（ZCode `contract.ts:6-13`，逐字）。 */
export interface SkillsListingDelta {
  names: string[];
  fingerprints: string[];
}

/** 显示名（ZCode `skills.ts:48-50`）。 */
export function skillDisplayName(skill: SkillsListingEntry): string {
  return skill.qualifiedName ?? skill.name;
}

/** 别名后缀（ZCode `skills.ts:52-56`）。 */
function bareAliasSuffix(skill: SkillsListingEntry): string {
  return skill.qualifiedName && skill.qualifiedName !== skill.name
    ? ` (also loadable as ${skill.name})`
    : "";
}

/** 按显示名排序（ZCode `skills.ts:29-31`）。 */
export function sortSkillsForListing(
  skills: readonly SkillsListingEntry[],
): SkillsListingEntry[] {
  return [...skills].sort((left, right) =>
    skillDisplayName(left).localeCompare(skillDisplayName(right)),
  );
}

/**
 * 完整格式的一行（ZCode `skills.ts:33-46`，逐字）。
 *
 * **指纹按这一行计算，不受预算降级影响**（ZCode 注释明确）。
 * 描述超过 250 字符时取前 249 再拼 `...`（共 252 字符）——这是 ZCode 的
 * 既定行为，不是"取前 250 再加省略号"。
 */
export function formatSkillLine(
  skill: SkillsListingEntry,
  maxDescriptionChars = MAX_SKILL_LISTING_DESCRIPTION_CHARS,
): string {
  const description = skill.whenToUse
    ? `${skill.description} - ${skill.whenToUse}`
    : skill.description;
  const trimmed =
    description.length > maxDescriptionChars
      ? `${description.slice(0, maxDescriptionChars - 1)}...`
      : description;
  return `- ${skillDisplayName(skill)}: ${trimmed}${bareAliasSuffix(skill)} (file: ${skill.path})`;
}

/**
 * 列表公告正文（ZCode `skills.ts:12-26`，逐字）。
 *
 * 预算判断用 `full.length`（JS 字符串长度，非字节）。超预算时**所有行一起**
 * 降级为"名称 + 路径"，不是逐行截断：混排会让模型以为某些技能没有描述。
 */
export function buildSkillsContent(
  skills: readonly SkillsListingEntry[],
  budget: number,
): string {
  const lines = [SKILLS_LISTING_HEADING, ""];
  const sortedSkills = sortSkillsForListing(skills);
  const full = [
    ...lines,
    ...sortedSkills.map((skill) => formatSkillLine(skill)),
  ].join("\n");
  if (full.length <= budget) return full;

  const namesOnly = sortedSkills.map(
    (skill) =>
      `- ${skillDisplayName(skill)}${bareAliasSuffix(skill)} (file: ${skill.path})`,
  );
  return [...lines, ...namesOnly].join("\n");
}

/**
 * 行指纹：FNV-1a 64 位（见文件头对偏离的说明）。
 *
 * 用两个 32 位半段拼接，避免 BigInt 在旧运行时的兼容问题；
 * 输出固定 16 位十六进制，与 ZCode 的 `sha256.slice(0,16)` 长度一致
 * （长度一致让"公告记录看起来一样"，便于对照日志）。
 */
export function skillsListingFingerprint(line: string): string {
  // FNV-1a 的 64 位常量拆成高低 32 位。
  let low = 0x84222325;
  let high = 0xcbf29ce4;
  for (let index = 0; index < line.length; index += 1) {
    const codePoint = line.charCodeAt(index);
    // 逐字节混入（UTF-16 高位与低位各混一次），保证中文路径也有区分度。
    low = (low ^ (codePoint & 0xff)) >>> 0;
    high = (high ^ ((codePoint >>> 8) & 0xff)) >>> 0;
    // 乘法散列（与 FNV 的 prime 同构的 32 位混合）。
    low = Math.imul(low, 0x01000193) >>> 0;
    high = Math.imul(high, 0x01000193) >>> 0;
    // 高低半段互相混入，避免只改高字节时 low 不变。
    high = (high ^ (low >>> 13)) >>> 0;
    low = (low ^ (high >>> 7)) >>> 0;
  }
  return (
    high.toString(16).padStart(8, "0") + low.toString(16).padStart(8, "0")
  ).slice(0, FINGERPRINT_LENGTH);
}

/**
 * 校验持久化的 delta（ZCode `listing-metadata.ts:5-20`，逐字约束）。
 *
 * 两个数组等长、元素均为字符串、**指纹去重后长度必须相等**
 * （重复指纹视为非法记录 → 恢复时被判非法会反复重发，所以必须在写入侧避免）。
 */
export function parseSkillsListingDelta(
  value: unknown,
): SkillsListingDelta | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;
  const { names, fingerprints } = value as Record<string, unknown>;
  if (!isStringArray(names) || !isStringArray(fingerprints)) return undefined;
  if (names.length !== fingerprints.length) return undefined;
  if (new Set(fingerprints).size !== fingerprints.length) return undefined;
  return { names: [...names], fingerprints: [...fingerprints] };
}

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === "string")
  );
}

export interface CollectSkillsListingInput {
  /** 当前实时目录（已启用技能）。 */
  skills: readonly SkillsListingEntry[];
  /** 历史里已有的公告指纹（从各条 `skills_listing` 记录汇总）。 */
  announcedFingerprints: ReadonlySet<string>;
  /** 本轮工具表里是否有 `Skill`。 */
  hasSkillTool: boolean;
  metadataBudget?: number;
}

export interface SkillsListingAnnouncement {
  content: string;
  delta: SkillsListingDelta;
}

/**
 * 收集本次要追加的技能公告（ZCode `listing.ts:21-54`，逐字）。
 *
 * 增量规则（ZCode 注释原文）：从有效历史回放已公告的整行指纹，
 * 当前目录里指纹没公告过的行进入本次公告。**删除不通知**；
 * 内容变化产生新指纹，在同一头部下重发。
 */
export function collectSkillsListing(
  input: CollectSkillsListingInput,
): SkillsListingAnnouncement | undefined {
  if (input.skills.length === 0) return undefined;
  if (!input.hasSkillTool) return undefined;

  const pending = sortSkillsForListing(input.skills)
    .map((skill) => ({
      skill,
      fingerprint: skillsListingFingerprint(formatSkillLine(skill)),
    }))
    .filter(({ fingerprint }) => !input.announcedFingerprints.has(fingerprint));
  if (pending.length === 0) return undefined;

  // 恢复要求指纹唯一；两行完全相同时只公告一次，
  // 否则这条记录恢复时被判为非法、反复重发（ZCode 同注释）。
  const batch = [
    ...new Map(pending.map((item) => [item.fingerprint, item])).values(),
  ];

  const delta: SkillsListingDelta = {
    names: batch.map(({ skill }) => skillDisplayName(skill)),
    fingerprints: batch.map(({ fingerprint }) => fingerprint),
  };
  return {
    content: buildSkillsContent(
      batch.map(({ skill }) => skill),
      input.metadataBudget ?? DEFAULT_SKILL_METADATA_BUDGET,
    ),
    delta,
  };
}
