/**
 * 技能端口与工具结果契约。
 *
 * 照 ZCode 的两层结构：
 * - `SkillPort`（`apps/zcode-cli/packages/core/src/tool/handlers/skill.ts:96-120`
 *   消费的端口）：agent-core 只声明"要加载某个技能"，不碰文件系统；
 * - `readSkillContent`（`adapters/src/skills/index.ts:293-314`）：
 *   adapter 负责读文件、字节截断、去 frontmatter。
 *
 * 为什么端口在 `@vela/shared` 而不在 `@vela/agent-core`：端口是 Host 侧
 * （services）要实现的契约，按 AGENTS.md 分层 `agent-core` 不能反向依赖
 * services；两侧都只依赖 shared 才能保持依赖方向。
 */

/**
 * 默认正文读取上限（ZCode `adapters/src/skills/index.ts:28`
 * `DEFAULT_MAX_SKILL_BYTES = 100_000`）。
 *
 * 单位是**字节**不是字符：中文技能按字符算会读到 3 倍于预期的内容。
 * 判定用文件 `stat().size`，不是去 frontmatter 之后的长度（ZCode 同实现）。
 */
export const DEFAULT_MAX_SKILL_BYTES = 100_000;

/** 加载请求（ZCode `LoadSkillRequest`）。 */
export interface LoadSkillRequest {
  /** 技能名：`Skill` 工具的 `skill` 参数原值（大小写敏感）。 */
  name: string;
  /** 工作目录：决定扫描哪些 `.zcode/skills` 与 `.agents/skills`。 */
  workingDirectory: string;
  /** 正文字节上限；超出时**保留头部**、从尾部截掉。 */
  maxBytes?: number;
}

/** 已加载的技能（ZCode `SkillContent`）。 */
export interface LoadedSkill {
  name: string;
  /** 去掉 frontmatter 并 trim 之后的正文（可能已被截断）。 */
  content: string;
  /** `dirname(SKILL.md)`，用于解释技能里的相对路径。 */
  baseDirectory: string;
  /** 是否因超限被截断。 */
  truncated: boolean;
}

/** 缩小版技能元数据：建议算法只需要名字（ZCode `discoverSkills` 的返回子集）。 */
export interface SkillPortEntry {
  name: string;
}

/**
 * 技能端口：agent-core 侧读取技能的唯一入口。
 *
 * 实现方（services）负责发现、启用态过滤与文件读取。端口**不负责**
 * "用户是否提到我"——那是 `$skill` 前言注入（`buildPromptContext`）的职责，
 * 与模型主动调用 `Skill` 工具是两条独立路径（ZCode 同样分成两条）。
 */
export interface SkillPort {
  /**
   * 按名加载技能正文。
   *
   * 找不到时**抛错**而不是返回 null：调用方（Skill 工具）要把"未知技能 +
   * 近似名建议"作为工具错误返回给模型，静默 null 会让模型以为加载成功、
   * 继续按空上下文执行。
   */
  loadSkill(request: LoadSkillRequest): Promise<LoadedSkill>;

  /**
   * 列出某个工作目录下已启用的技能（ZCode `SkillPort.discoverSkills`）。
   *
   * 未知技能名时用它算近似建议。**必须按调用方传入的 cwd 过滤**：
   * 用"全量技能"做候选会出现"推荐另一个项目的私有技能"。
   * 读目录失败时实现方应抛错，调用方会 catch 后退化为"只报找不到"
   * （ZCode `skill.ts:173-178` 同语义）。
   */
  discoverSkills(request: {
    workingDirectory: string;
  }): Promise<SkillPortEntry[]>;
}
