import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { existsSync } from "node:fs";
import {
  MAX_SKILL_DESCRIPTION_LENGTH,
  SKILL_FILE_NAME,
  collectMentionedSkillNames,
  type SkillDiagnostic,
  type SkillMetadata,
  type SkillScope,
  type SkillSummary,
  type SkillsCapability,
  type SkillsListResult,
  type SkillsPromptContext,
  type SkillPort,
} from "@vela/shared";
import { createServiceLogger } from "../service-logger.js";
import type { ISkillsService } from "./contract.js";
import { readSkillFrontmatter } from "./frontmatter.js";
import { walkSkillMarkdownPaths } from "./discovery.js";
import { resolveSkillPath, resolveSkillRoots, type SkillRootDescriptor } from "./roots.js";
import { createSkillPort } from "./port.js";
import { updateJsonObjectFile } from "./state-file.js";

/**
 * 技能服务实现。
 *
 * 逐条照 ZCode `packages/services/src/skills/skillsService.ts:840-1129` 的
 * `discoverSkills` / `list` / `setEnabled` / `buildPromptContext` 移植。
 * Vela 不搬插件体系（无插件市场），因此 `resolvePluginSkillRootDescriptors`
 * 与 `pluginName` / `pluginId` 字段整体省略，其余判定逐字对齐。
 *
 * 已确认照抄、容易"顺手改坏"的细节：
 * - **name 缺失用目录名兜底**，不产 `skill_missing_name`。ZCode 的注释记录了
 *   原因：手写 skill 常常没有 frontmatter，报一条"不可操作的诊断"只是噪音。
 *   `skill_missing_name` 只在目录名本身也取不到时才可能出现（几乎不可达），
 *   代码保留以对齐诊断集合。
 * - **description 超限是跳过该技能**，不是截断：截断后的描述会误导模型。
 * - **`sourcePath` 存扫描命中的原路径**，`path` 存 realpath 后的路径。
 *   软链导入的技能删除时才能只删链接本体。
 * - **`.agents` 根下的技能若被 `.zcode` 覆盖则跳过**，判据是"同目录名存在
 *   SKILL.md"或"name（小写归一）已出现在用户级 `.zcode` 根里"。
 * - **排序 name → scope → path**，全部 `localeCompare`。
 * - **id = `${scope}:${name}:${sha256(realpath).slice(0,12)}`**。ZCode 前缀是
 *   provider（Vela 只有一家，省略），其余逐字。
 *
 * 已确认偏离（ZCode 有、Vela 不做）：
 * - **不写 `skills-audit.log`**。ZCode 每次激活技能都往 `~/.zcode/v2/`
 *   追加一行 `{createdAt, workspacePath, workspaceIdentity, activatedSkillNames}`。
 *   ZCode 这么做有远程 workspace 与多端归因需求；Vela 是单机单窗口，
 *   激活结果已经在会话行里可见（用户消息原文 + 注入块），
 *   再写一份平行日志只会多一条需要轮转的文件。若将来做多窗口/远程，
 *   这里必须补齐（否则无法回答"哪个工作区激活了什么"）。
 * - **`provider` / `workspaceIdentity` 参数不接收**：Vela 只有一个 Agent
 *   provider 与一个数据库，两个字段都退化成常量，放进契约只会成为
 *   "永远传同一个值"的噪声。
 */

const SKILL_META_FILE_NAME = "_meta.json";
const log = createServiceLogger("skills");

/** 技能 id 的稳定哈希部分（ZCode `hashStableIdPart`，sha256 前 12 位）。 */
function hashStableIdPart(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 12);
}

function buildSkillId(params: {
  scope: SkillScope;
  name: string;
  path: string;
}): string {
  return `${params.scope}:${params.name}:${hashStableIdPart(params.path)}`;
}

/** 配置里按路径存启停，比较前统一成正斜杠（ZCode `normalizeSkillConfigPath`）。 */
function normalizeSkillConfigPath(path: string): string {
  return path.replaceAll("\\", "/");
}

function normalizeSkillNameKey(name: string): string {
  return name.trim().toLowerCase();
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function escapeXmlAttribute(value: string): string {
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
function buildActivatedSkillsPromptBlock(skills: SkillSummary[]): string {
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

/**
 * `_meta.json` 是第三方安装器写的附加信息。
 * 损坏 / 字段缺失都不影响 SKILL.md 本体展示（ZCode `readSkillMetadata`）。
 */
async function readSkillMetadata(
  skillPath: string,
  workspaceBoundary?: string,
): Promise<SkillMetadata | undefined> {
  const metaPath = await resolveSkillPath(join(dirname(skillPath), SKILL_META_FILE_NAME), workspaceBoundary);
  if (!metaPath) return undefined;
  const raw = await readFile(metaPath, "utf-8").catch(() => null);
  if (!raw) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
  if (!isObjectRecord(parsed)) return undefined;

  const metadata: SkillMetadata = {};
  if (typeof parsed.slug === "string" && parsed.slug.trim().length > 0) {
    metadata.slug = parsed.slug.trim();
  }
  if (typeof parsed.version === "string" && parsed.version.trim().length > 0) {
    metadata.version = parsed.version.trim();
  }
  if (typeof parsed.ownerId === "string" && parsed.ownerId.trim().length > 0) {
    metadata.ownerId = parsed.ownerId.trim();
  }
  if (
    typeof parsed.publishedAt === "number" &&
    Number.isFinite(parsed.publishedAt)
  ) {
    metadata.publishedAt = parsed.publishedAt;
  }
  return Object.keys(metadata).length > 0 ? metadata : undefined;
}

/** 读一个 SKILL.md 的 name（小写归一），读不到用目录名兜底。 */
async function readSkillNameKey(skillPath: string): Promise<string> {
  const fallbackName = basename(dirname(skillPath));
  try {
    const parsed = readSkillFrontmatter(await readFile(skillPath, "utf-8"));
    const rawName = parsed.hasFrontmatter ? parsed.name.trim() : fallbackName;
    return normalizeSkillNameKey(rawName || fallbackName);
  } catch {
    return normalizeSkillNameKey(fallbackName);
  }
}

/**
 * 一个根下全部技能的 name 集合（ZCode `collectSkillNameKeysInRoot`）。
 *
 * 诊断数组**不并入** `list` 的结果（ZCode 同行为，用局部数组丢弃）：
 * 这只是 `.agents` 覆盖判定的附属扫描，它的 `skill_scan_failed` 会让同一
 * 目录在诊断里出现两次，且与"该技能是否会被列出"无关。
 */
async function collectSkillNameKeysInRoot(
  rootPath: string,
): Promise<Set<string>> {
  const nameKeys = new Set<string>();
  if (!existsSync(rootPath)) return nameKeys;
  for (const skillPath of await collectSkillMarkdownPaths(rootPath, [])) {
    nameKeys.add(await readSkillNameKey(skillPath));
  }
  return nameKeys;
}

/**
 * 用户级 `.agents/skills` 里的技能是否已被 `.zcode/skills` 覆盖
 * （ZCode `isUserAgentsSkillCoveredByZcode`）。
 *
 * 只对用户级 `.agents` 根生效：workspace 级两个根是**合并**语义（见 `roots.ts`），
 * 用户级才是"`~/.zcode` 优先、`~/.agents` 补缺"，与 ZCode 一致。
 */
async function isUserAgentsSkillCoveredByZcode(params: {
  skillPath: string;
  root: SkillRootDescriptor;
  userZcodeRoot: string | null;
  userZcodeSkillNameKeys: Set<string>;
}): Promise<boolean> {
  const { skillPath, root, userZcodeRoot, userZcodeSkillNameKeys } = params;
  if (root.scope !== "user" || root.kind !== "agents") return false;
  if (!userZcodeRoot) return false;
  if (
    existsSync(
      join(userZcodeRoot, basename(dirname(skillPath)), SKILL_FILE_NAME),
    )
  ) {
    return true;
  }
  return userZcodeSkillNameKeys.has(await readSkillNameKey(skillPath));
}

/** 收集一个根下的全部 SKILL.md（ZCode `collectSkillMarkdownPaths`）。 */
async function collectSkillMarkdownPaths(
  rootPath: string,
  diagnostics: SkillDiagnostic[],
  workspaceBoundary?: string,
): Promise<string[]> {
  const discovered = new Set<string>();
  for await (const skillPath of walkSkillMarkdownPaths(rootPath, {
    workspaceBoundary,
    onError: (path, error) => {
      diagnostics.push({
        code: "skill_scan_failed",
        severity: "warning",
        message:
          error instanceof Error
            ? error.message
            : `Failed to scan skill directory: ${path}`,
        path,
      });
    },
  })) {
    discovered.add(skillPath);
  }
  return [...discovered].sort((left, right) => left.localeCompare(right));
}

interface DiscoverResult {
  skills: SkillSummary[];
  diagnostics: SkillDiagnostic[];
}

/**
 * 扫描所有根，返回未附加启停态的技能。
 *
 * `includeUserSkills` 由能力位决定：ZCode 在 CLI runtime 下不扫用户级根
 * （`userScopeAvailable: false`）。Vela 是单机桌面，恒为 true，
 * 但仍保留判定结构，避免将来加 CLI target 时再拆一遍。
 */
async function discoverSkills(params: {
  workspacePath: string;
  includeUserSkills: boolean;
  homeDirectory: string;
}): Promise<DiscoverResult> {
  const allRoots = await resolveSkillRoots(params.workspacePath, {
    homeDirectory: params.homeDirectory,
  });
  const roots = params.includeUserSkills
    ? allRoots
    : allRoots.filter((root) => root.scope !== "user");

  const diagnostics: SkillDiagnostic[] = [];
  const skills: SkillSummary[] = [];

  const userZcodeRoot =
    roots.find((root) => root.scope === "user" && root.kind === "zcode")
      ?.path ?? null;
  const userZcodeSkillNameKeys =
    params.includeUserSkills && userZcodeRoot
      ? await collectSkillNameKeysInRoot(userZcodeRoot)
      : new Set<string>();

  const seenSkillPaths = new Set<string>();
  for (const root of roots) {
    // 根不存在是常态（多数项目没有 .zcode/skills），不产诊断。
    if (!existsSync(root.path)) continue;

    const skillPaths = await collectSkillMarkdownPaths(root.path, diagnostics, root.workspaceBoundary);
    for (const skillPath of skillPaths) {
      if (
        await isUserAgentsSkillCoveredByZcode({
          skillPath,
          root,
          userZcodeRoot,
          userZcodeSkillNameKeys,
        })
      ) {
        continue;
      }
      // 去重按 realpath：软链导入与目标各扫一次时只保留先到的那条。
      const canonicalSkillPath = await resolveSkillPath(skillPath, root.workspaceBoundary);
      if (!canonicalSkillPath || seenSkillPaths.has(canonicalSkillPath)) continue;
      seenSkillPaths.add(canonicalSkillPath);

      // 扫描与读取之间文件可能已被删除（外部编辑器 / 安装器并发操作）。
      // ZCode 在这里静默跳过：把它报成 skill_read_failed 会让"用户刚删掉的
      // 技能"在诊断里留一条错误，实际下一轮扫描就恢复正常。
      if (!existsSync(skillPath)) continue;

      let markdown: string;
      try {
        markdown = await readFile(canonicalSkillPath, "utf-8");
      } catch (error) {
        diagnostics.push({
          code: "skill_read_failed",
          severity: "warning",
          message:
            error instanceof Error
              ? error.message
              : `Failed to read skill: ${skillPath}`,
          path: skillPath,
        });
        continue;
      }

      const parsed = readSkillFrontmatter(markdown);
      const skillFolderName = basename(dirname(skillPath));

      // name 校验只要求非空；大小写 / 下划线是其它 skill 生态的合法显示名。
      // 缺 frontmatter 的手写 skill 用目录名兜底，metadata 留空（ZCode 同行为）。
      const rawName = parsed.hasFrontmatter
        ? parsed.name.trim()
        : skillFolderName;
      const resolvedName = rawName || skillFolderName;
      if (!resolvedName) {
        diagnostics.push({
          code: "skill_missing_name",
          severity: "error",
          message: `Skill frontmatter must include a name: ${skillPath}`,
          path: skillPath,
        });
        continue;
      }

      const description = parsed.hasFrontmatter
        ? parsed.description.trim()
        : "";
      // 超限跳过而不是截断：截断后的描述会让模型误判触发条件。
      if (description.length > MAX_SKILL_DESCRIPTION_LENGTH) {
        diagnostics.push({
          code: "skill_description_too_long",
          severity: "error",
          message: `Skill description is too long (>${MAX_SKILL_DESCRIPTION_LENGTH}): ${resolvedName}`,
          path: skillPath,
          skillName: resolvedName,
        });
        continue;
      }

      const body = parsed.body.trim();
      const metadata = await readSkillMetadata(skillPath, root.workspaceBoundary);
      skills.push({
        id: buildSkillId({
          scope: root.scope,
          name: resolvedName,
          path: canonicalSkillPath,
        }),
        name: resolvedName,
        description,
        body,
        // path 是 SKILL.md 文件路径，不是技能目录：mention 链接、UI 跳转与
        // 日志需要同一份标准定位信息（ZCode 修过这个 bug）。
        path: canonicalSkillPath,
        // 原始扫描路径（未 realpath），软链删除时定位链接本体用。
        sourcePath: skillPath,
        scope: root.scope,
        // 启停态在 list() 里按路径附加，发现阶段恒 true。
        enabled: true,
        ...(metadata ? { metadata } : {}),
      });
    }
  }

  skills.sort((left, right) => {
    const byName = left.name.localeCompare(right.name);
    if (byName !== 0) return byName;
    const byScope = left.scope.localeCompare(right.scope);
    return byScope !== 0 ? byScope : left.path.localeCompare(right.path);
  });

  return { skills, diagnostics };
}

/** 按路径附加启停态：缺省（无记录）= 启用（ZCode `attachEnabledState`）。 */
function attachEnabledState(
  skills: SkillSummary[],
  enabledByPath: Record<string, boolean>,
): SkillSummary[] {
  return skills.map((skill) => ({
    ...skill,
    enabled: enabledByPath[normalizeSkillConfigPath(skill.path)] ?? true,
  }));
}

export interface SkillsServiceOptions {
  /** 用户主目录（`~`）。由 Host 注入，服务不自己读 `os.homedir()`。 */
  homeDirectory: string;
  /**
   * 启停状态文件。
   *
   * **已确认偏离**：ZCode 写 `~/.zcode/cli/config.json` 的 `skills` 字段
   * （与 MCP、插件等共享一份 CLI 配置）。Vela 没有 CLI 配置体系，
   * 单独用 `<userData>/skills-state.json`，**只放 skills 一个字段**。
   * 因此 ZCode `updateJsonObjectFile` 的"写前重读只改自己字段"在这里
   * 仍然保留——它同时保证了"文件被外部改坏时不覆盖"。
   */
  stateFilePath: string;
}

/**
 * 创建技能服务与其配套的 `SkillPort`。
 *
 * 两者一起返回而不是让 Host 分别构造：端口依赖的"按 cwd 列已启用技能"
 * 就是服务的 `list` 逻辑，分开构造会出现两份扫描与两份启停读取，
 * 最终表现为"设置页与 Skill 工具看到不同技能集"。
 */
export function createSkillsService(options: SkillsServiceOptions): {
  service: ISkillsService;
  skillPort: SkillPort;
} {
  /**
   * 写盘串行化。ZCode 用 `writeQueue` 串起来的原因：并发的
   * `setEnabled` 各自"发现→改→整份写回"，交错执行会丢更新
   * （后写者用旧快照覆盖前写者）。
   */
  let writeQueue: Promise<void> = Promise.resolve();

  /**
   * 列表展示用的启停读取：文件损坏时按空配置展示，不阻塞浏览。
   * 写入路径走 `updateJsonObjectFile`，损坏时报错不写。
   * （ZCode `readCliConfigFile` 的注释明确了这个分工。）
   */
  async function readSkillEnabledMap(): Promise<Record<string, boolean>> {
    let config: Record<string, unknown>;
    try {
      const raw = await readFile(options.stateFilePath, "utf-8");
      const parsed = JSON.parse(raw) as unknown;
      config = isObjectRecord(parsed) ? parsed : {};
    } catch {
      return {};
    }
    const skillsConfig = isObjectRecord(config.skills) ? config.skills : {};
    const result: Record<string, boolean> = {};
    for (const [path, value] of Object.entries(skillsConfig)) {
      if (isObjectRecord(value) && typeof value.enable === "boolean") {
        result[normalizeSkillConfigPath(path)] = value.enable;
      }
    }
    return result;
  }

  /**
   * 写启停。**开启是默认值，不落盘**——删掉键才能跟随默认配置变化；
   * 只有显式关闭才写 `{ enable: false }`。整份 `skills` 空了就删掉字段。
   * （ZCode `writeSkillEnabledMap`，注释里记录了不落盘 true 的原因。）
   */
  async function writeSkillEnabledMap(
    next: Record<string, boolean>,
  ): Promise<void> {
    await updateJsonObjectFile(options.stateFilePath, (current) => {
      const config = { ...current };
      const skillsConfig = isObjectRecord(config.skills)
        ? { ...config.skills }
        : {};
      for (const path of Object.keys(next).sort((left, right) =>
        left.localeCompare(right),
      )) {
        const normalizedPath = normalizeSkillConfigPath(path);
        const enable = next[path];
        if (enable) {
          delete skillsConfig[normalizedPath];
        } else {
          skillsConfig[normalizedPath] = { enable };
        }
      }
      if (Object.keys(skillsConfig).length > 0) {
        config.skills = skillsConfig;
      } else {
        delete config.skills;
      }
      return config;
    });
  }

  const resolveCapability = (): SkillsCapability => ({
    userScopeAvailable: true,
  });

  async function listSkills(workspacePath: string): Promise<SkillsListResult> {
    const capability = resolveCapability();
    const { skills: discovered, diagnostics } = await discoverSkills({
      workspacePath,
      includeUserSkills: capability.userScopeAvailable,
      homeDirectory: options.homeDirectory,
    });
    const enabledByPath = await readSkillEnabledMap();
    return {
      skills: attachEnabledState(discovered, enabledByPath),
      capability,
      diagnostics,
    };
  }

  // 端口依赖：`Skill` 工具加载正文时按 cwd 取已启用技能。
  // 复用 listSkills 而不是再写一份扫描：两条路径必须看到同一批技能，
  // 否则会出现"设置页显示已启用、工具加载报找不到"。
  const skillPort = createSkillPort({
    async listEnabled(workingDirectory) {
      const { skills } = await listSkills(workingDirectory);
      return skills
        .filter((skill) => skill.enabled)
        .map((skill) => ({ name: skill.name, path: skill.path }));
    },
  });

  const service: ISkillsService = {
    list: async (input) => listSkills(input.workspacePath),

    async setEnabled(input) {
      const runUpdate = async (): Promise<void> => {
        const capability = resolveCapability();
        // 重新扫描而不是让调用方传路径：skillId 只含哈希，服务端必须
        // 用同一份发现逻辑定位当前路径（文件移动后 id 会变，找不到就报错）。
        const { skills } = await discoverSkills({
          workspacePath: input.workspacePath,
          includeUserSkills: capability.userScopeAvailable,
          homeDirectory: options.homeDirectory,
        });
        const skill = skills.find((item) => item.id === input.skillId);
        if (!skill) {
          throw new Error(`Skill not found: ${input.skillId}`);
        }
        const enabledByPath = await readSkillEnabledMap();
        enabledByPath[normalizeSkillConfigPath(skill.path)] = input.enabled;
        await writeSkillEnabledMap(enabledByPath);
        log.info("skill enable toggled", {
          skillId: input.skillId,
          enabled: input.enabled,
        });
      };

      const queued = writeQueue.then(runUpdate, runUpdate);
      writeQueue = queued.catch(() => {});
      await queued;
      return { ok: true };
    },

    async buildPromptContext(input): Promise<SkillsPromptContext> {
      const mentionedSkillNames = collectMentionedSkillNames(input.prompt);
      if (mentionedSkillNames.size === 0) {
        return { prompt: input.prompt, activatedSkillNames: [] };
      }

      const { skills } = await listSkills(input.workspacePath);
      // 名字精确匹配（区分大小写）：`$Name` 与 `name` 是不同技能，
      // 模糊匹配会让用户"提到 A 却激活 B"。
      const activatedSkills = skills.filter(
        (skill) => skill.enabled && mentionedSkillNames.has(skill.name),
      );
      if (activatedSkills.length === 0) {
        return { prompt: input.prompt, activatedSkillNames: [] };
      }

      const activatedSkillNames = activatedSkills.map((skill) => skill.name);
      // 技能正文只在用户显式提到时才进入上下文，避免把整个技能库
      // 每轮都注入（ZCode 注释同理由）。
      return {
        prompt: `${input.prompt}\n\n${buildActivatedSkillsPromptBlock(activatedSkills)}`,
        activatedSkillNames,
      };
    },
  };

  return { service, skillPort };
}
