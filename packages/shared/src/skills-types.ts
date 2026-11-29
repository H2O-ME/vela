import { z } from "zod";

/**
 * 技能（skills）契约。
 *
 * 逐条照 ZCode 搬运，来源：
 * - `packages/shared/src/skills-types.ts`（领域类型）
 * - `packages/shared/src/skill-scan-policy.ts`（扫描策略，纯逻辑无 IO）
 *
 * 放在 `@vela/shared` 的理由与 ZCode 相同：桌面端（services）与 agent 端
 * （适配器扫描）**必须看到同一批技能**，两边对"该进入哪些目录"用同一份规则，
 * 否则会出现"UI 列出来了、模型读不到"的发现语义分裂。ZCode 把这条写进了
 * `skill-scan-policy.ts` 的注释，Vela 沿用同一布局。
 */

// ---------------------------------------------------------------------------
// 扫描策略（纯常量 + 纯函数，无 IO —— 不能引入 node:*，否则破坏 web bundle）
// 照 ZCode `packages/shared/src/skill-scan-policy.ts:11-61`。
// ---------------------------------------------------------------------------

/** 技能定义文件名（ZCode `skill-scan-policy.ts:12`）。 */
export const SKILL_FILE_NAME = "SKILL.md";

/**
 * 递归扫描技能目录时直接跳过的子目录名（ZCode `skill-scan-policy.ts:21-34`）。
 *
 * 只跳过 `.` 开头目录不够：`node_modules` 等内容目录会被整棵递归吃进去，
 * ZCode 记录过 Windows 上把单次 `skills.list` 放大到 69–256s。这些目录里
 * 不会存放用户技能，统一排除。
 */
export const SKILL_SCAN_EXCLUDED_DIRECTORY_NAMES: ReadonlySet<string> = new Set(
  [
    "node_modules",
    "dist",
    "build",
    "out",
    "target",
    "vendor",
    "coverage",
    ".cache",
    ".next",
    ".turbo",
    ".venv",
    "__pycache__",
  ],
);

/**
 * 递归扫描的最大深度（相对扫描根，根自身为 0）。
 *
 * 真实技能布局很浅：`root/<name>/SKILL.md`，分组场景至多
 * `root/<group>/<name>/SKILL.md`。给到 8 层留足冗余，同时作为 symlink /
 * junction 形成的超深目录链的兜底刹车（ZCode 同值）。
 */
export const MAX_SKILL_SCAN_DEPTH = 8;

/**
 * 技能目录下默认不进入以 `.` 开头的子目录，避免 `.agents` / `.cursor` 等
 * vendored 副本与软链镜像重复列出；`.system` 是唯一例外（系统内置技能）。
 * 照 ZCode `SKILL_DISCOVERY_DOT_DIR_ALLOWLIST`。
 */
const SKILL_DISCOVERY_DOT_DIR_ALLOWLIST: ReadonlySet<string> = new Set([
  ".system",
]);

/** 判断递归扫描是否应进入某个子目录项（ZCode `skill-scan-policy.ts:53-61`）。 */
export function shouldWalkSkillDirectoryEntry(entryName: string): boolean {
  if (SKILL_SCAN_EXCLUDED_DIRECTORY_NAMES.has(entryName)) return false;
  if (!entryName.startsWith(".")) return true;
  return SKILL_DISCOVERY_DOT_DIR_ALLOWLIST.has(entryName);
}

// ---------------------------------------------------------------------------
// 领域类型
// 照 ZCode `packages/shared/src/skills-types.ts`。
// ---------------------------------------------------------------------------

/** 作用域（`skills-types.ts:1`）。Vela 无插件市场，`plugin` 保留但当前不产出。 */
export const skillScopeSchema = z.enum(["workspace", "user", "plugin"]);
export type SkillScope = z.infer<typeof skillScopeSchema>;

/** `_meta.json` 里的安装器附加信息（`skills-types.ts:3-8`）。 */
export const skillMetadataSchema = z.object({
  slug: z.string().optional(),
  version: z.string().optional(),
  ownerId: z.string().optional(),
  publishedAt: z.number().optional(),
});
export type SkillMetadata = z.infer<typeof skillMetadataSchema>;

/**
 * 一条技能（`skills-types.ts:10-29`）。
 *
 * 字段顺序与 ZCode 一致；Vela 省略的三个：
 * - `pluginName` / `pluginId`：没有插件市场；
 * - `metadata` 保留（`_meta.json` 是第三方安装器写的，与插件体系无关）。
 */
export const skillSummarySchema = z.object({
  /** `${scope}:${name}:${sha256(path).slice(0, 12)}`（ZCode `buildSkillId`）。 */
  id: z.string(),
  name: z.string(),
  description: z.string(),
  /** frontmatter 之后的正文，激活时原样注入。 */
  body: z.string(),
  /** realpath 之后的 `SKILL.md` 绝对路径。 */
  path: z.string(),
  /**
   * 发现阶段命中的原始路径（未 realpath）。
   * 软链导入的技能里 `path` 指向目标文件，`sourcePath` 才指向链接本体；
   * 删除时必须用它才能只删链接、不动目标（ZCode `skills-types.ts:16-21`）。
   */
  sourcePath: z.string().optional(),
  scope: skillScopeSchema,
  enabled: z.boolean(),
  metadata: skillMetadataSchema.optional(),
});
export type SkillSummary = z.infer<typeof skillSummarySchema>;

/** 用户级技能是否可用（`skills-types.ts:31-34`）。 */
export const skillsCapabilitySchema = z.object({
  userScopeAvailable: z.boolean(),
  userScopeReason: z.literal("desktop_only").optional(),
});
export type SkillsCapability = z.infer<typeof skillsCapabilitySchema>;

/**
 * 诊断码（`skills-types.ts:36-52`）。
 * Vela 只保留实际会产出的子集：插件相关码随插件体系一起省略；
 * `skill_too_large` 保留——Vela 在 adapter 读取时会用它。
 */
export const skillDiagnosticCodeSchema = z.enum([
  "skill_root_not_found",
  "skill_scan_failed",
  "skill_read_failed",
  "skill_missing_frontmatter",
  "skill_invalid_frontmatter",
  "skill_missing_name",
  "skill_invalid_name",
  "skill_missing_description",
  "skill_description_too_long",
  "skill_unknown_frontmatter",
  "skill_duplicate_name",
  "skill_too_large",
  "skill_not_found",
]);
export type SkillDiagnosticCode = z.infer<typeof skillDiagnosticCodeSchema>;

export const skillDiagnosticSchema = z.object({
  code: skillDiagnosticCodeSchema,
  severity: z.enum(["warning", "error"]),
  message: z.string(),
  path: z.string().optional(),
  skillName: z.string().optional(),
});
export type SkillDiagnostic = z.infer<typeof skillDiagnosticSchema>;

export const skillsListResultSchema = z.object({
  skills: z.array(skillSummarySchema),
  capability: skillsCapabilitySchema,
  diagnostics: z.array(skillDiagnosticSchema),
});
export type SkillsListResult = z.infer<typeof skillsListResultSchema>;

export const skillsPromptContextSchema = z.object({
  prompt: z.string(),
  activatedSkillNames: z.array(z.string()),
});
export type SkillsPromptContext = z.infer<typeof skillsPromptContextSchema>;

// ---------------------------------------------------------------------------
// 常量与纯函数
// ---------------------------------------------------------------------------

/**
 * frontmatter description 上限（`skillsService.ts:52-53`，ZCode 注释标注
 * 对齐 CLI adapter `index.ts:19`）。超限产出 `skill_description_too_long`
 * 并**跳过该技能**——不是截断，因为截断后的描述会误导模型。
 */
export const MAX_SKILL_DESCRIPTION_LENGTH = 1024;

/**
 * skills listing 的渲染常量（`context/sections/skills.ts:7-9`）已移到
 * `skills-listing.ts`：那边是唯一的消费方（`buildSkillsContent` /
 * `formatSkillLine`），常量与使用处放在一起才不会出现"改了这里、
 * 用的人不知道"。这里不再重复导出。

/**
 * 从草稿里收集 `$skill-name` 形式的引用（`skillsService.ts:236-245`）。
 *
 * 正则逐字照搬：只认 `$` 后跟小写字母/数字、可带 `-` 分段的名字。
 * 大写、下划线、中文、数字开头都不匹配——所以含大写或下划线的技能名
 * 永远无法通过 `$` 命中（ZCode 的既定行为，不是 bug）。
 */
export function collectMentionedSkillNames(prompt: string): Set<string> {
  const names = new Set<string>();
  for (const match of prompt.matchAll(/\$([a-z0-9]+(?:-[a-z0-9]+)*)/g)) {
    const name = match[1];
    if (name) names.add(name);
  }
  return names;
}
