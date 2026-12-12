import { createHash } from "node:crypto";
import type { SkillScope, SkillSummary } from "@vela/shared";

/**
 * 技能纯函数（从 service.ts 拆出 —— 单文件超出架构 600 行上限）。
 *
 * id 构造、路径归一、激活注入块、_meta 解析都与 ZCode 同名函数逐字对应；
 * 这些是无状态纯逻辑，从服务实现中独立便于单独审阅。
 */

/** 技能 id 的稳定哈希部分（ZCode `hashStableIdPart`，sha256 前 12 位）。 */
export function hashStableIdPart(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 12);
}

export function buildSkillId(params: {
  scope: SkillScope;
  name: string;
  path: string;
}): string {
  return `${params.scope}:${params.name}:${hashStableIdPart(params.path)}`;
}

/** 配置里按路径存启停，比较前统一成正斜杠（ZCode `normalizeSkillConfigPath`）。 */
export function normalizeSkillConfigPath(path: string): string {
  return path.replaceAll("\\", "/");
}

export function normalizeSkillNameKey(name: string): string {
  return name.trim().toLowerCase();
}

export function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function escapeXmlAttribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/**
 * 激活技能的注入块（ZCode `buildActivatedSkillsPromptBlock`，逐字）。
 * XML 转义只作用于 name / path 属性；body 原样。
 */
export function buildActivatedSkillsPromptBlock(skills: SkillSummary[]): string {
  return [
    "<available_skills>",
    ...skills.map((skill) =>
      [
        `<activated_skill name="${escapeXmlAttribute(skill.name)}" path="${escapeXmlAttribute(skill.path)}">`,
        skill.body,
        "</activated_skill>",
      ].join("\n"),
    ),
    "</available_skills>",
  ].join("\n");
}
