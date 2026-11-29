import { open, readFile, stat } from "node:fs/promises";
import { dirname } from "node:path";
import {
  DEFAULT_MAX_SKILL_BYTES,
  type LoadedSkill,
  type LoadSkillRequest,
  type SkillPort,
  type SkillPortEntry,
} from "@vela/shared";

/**
 * `SkillPort` 的 Host 侧实现：让 `Skill` 工具能从磁盘加载技能正文。
 *
 * 逐条照 ZCode `apps/zcode-cli/packages/adapters/src/skills/index.ts:293-333`
 * 的 `readSkillContent` / `stripFrontmatter` 移植。
 *
 * 三个容易搞错的点：
 *
 * 1. **截断保留头部**。ZCode 用 `readFirstBytes(path, maxBytes)` 从 offset 0 读；
 *    保留尾部会让模型只看到技能结尾的"检查清单"，而看不到开头的适用条件。
 * 2. **截断判定用文件 `stat().size`**，不是去 frontmatter 之后的长度：
 *    frontmatter 也算在技能体积里（ZCode 同实现）。
 * 3. **剥离 frontmatter 用的是按行版，不是服务层的宽松版**。按行版只认
 *    "首行 trim 后正好是 `---`"且其后存在独立 `---` 行，并先去掉 BOM；
 *    服务层的宽松版允许 leaked body 等历史写法。两条路径各自对齐 ZCode，
 *    不合并成一份——合并后必然有一侧行为变化。
 */

/** 端口需要的技能目标：名字 + SKILL.md 绝对路径。 */
export interface SkillPortTarget {
  name: string;
  /** `SKILL.md` 绝对路径。 */
  path: string;
}

/**
 * 端口依赖：由 Host 注入"按工作目录列出已启用技能"的能力。
 *
 * 不直接把 `ISkillsService` 塞进来：端口在 services 包内部，
 * 直接依赖服务接口会让"端口实现"与"服务实现"互相引用；
 * 这里只需要一个函数，测试也能直接替换。
 */
export interface SkillPortDeps {
  /** 指定工作目录下已启用的技能（name + SKILL.md 绝对路径）。 */
  listEnabled(workingDirectory: string): Promise<SkillPortTarget[]>;
}

/** 去掉 UTF-8 BOM（编辑器保存时可能带），否则首行 `---` 判定失败。 */
function stripBom(content: string): string {
  return content.startsWith("\uFEFF") ? content.slice(1) : content;
}

/**
 * 按行剥离 frontmatter（ZCode `index.ts:325-333`）。
 *
 * 与 `frontmatter.ts` 的 `readSkillFrontmatter` 是**两份实现**，故意的：
 * 那一份负责解析字段（宽松、容忍历史写法），这一份只负责"把元数据段从
 * 正文里切掉"（严格、按行）。ZCode 两处也是分开的。
 */
export function stripSkillFrontmatter(content: string): string {
  const normalized = stripBom(content);
  if (!normalized.startsWith("---")) return content;
  const lines = normalized.split(/\r?\n/);
  const endIndex = lines.findIndex(
    (line, index) => index > 0 && line.trim() === "---",
  );
  if (endIndex <= 0) return content;
  return lines.slice(endIndex + 1).join("\n");
}

/** 从文件头部读至多 `maxBytes` 字节（ZCode `readFirstBytes`，offset 0）。 */
async function readFirstBytes(path: string, maxBytes: number): Promise<Buffer> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(maxBytes);
    const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

export function createSkillPort(deps: SkillPortDeps): SkillPort {
  return {
    async loadSkill(request: LoadSkillRequest): Promise<LoadedSkill> {
      const targets = await deps.listEnabled(request.workingDirectory);
      // 名字精确匹配（区分大小写）。ZCode 还会比对 plugin `qualifiedName`，
      // Vela 无插件前缀。
      const target = targets.find((item) => item.name === request.name);
      if (!target) {
        // 抛错让工具层转成"未知技能 + 近似建议"，不返回空正文。
        throw new Error(`Unknown skill: ${request.name}`);
      }

      const maxBytes = request.maxBytes ?? DEFAULT_MAX_SKILL_BYTES;
      const info = await stat(target.path);
      const truncated = info.size > maxBytes;
      const buffer = truncated
        ? await readFirstBytes(target.path, maxBytes)
        : await readFile(target.path);
      const content = stripSkillFrontmatter(buffer.toString("utf8")).trim();

      return {
        name: target.name,
        content,
        // baseDirectory 是技能目录（`dirname(SKILL.md)`），
        // 用于解释正文里的相对路径；不加尾斜杠（ZCode 同实现）。
        baseDirectory: dirname(target.path),
        truncated,
      };
    },

    async discoverSkills(request: {
      workingDirectory: string;
    }): Promise<SkillPortEntry[]> {
      // ZCode 的 `discoverSkills` 返回完整元数据；建议算法只要名字。
      // 必须按调用方 cwd 过滤，否则会推荐别的项目的私有技能。
      const targets = await deps.listEnabled(request.workingDirectory);
      return targets.map((target) => ({ name: target.name }));
    },
  };
}
