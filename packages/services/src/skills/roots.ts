import { realpath } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/**
 * 技能根目录解析。
 *
 * 照 ZCode 两处实现合并：`packages/services/src/skills/skillsService.ts:125-221`
 * （桌面端：祖先链 + worktree 根）与
 * `apps/zcode-cli/packages/adapters/src/skills/roots.ts:21-71`（agent 端同链）。
 *
 * 三条必须照抄的规则：
 *
 * 1. **向上到 `.git` 为止**，每一层目录都收 `.zcode/skills` 与 `.agents/skills`。
 *    找不到 `.git` 只用 workspacePath 自身——仓库根的技能对子目录可见，
 *    仓库外的不继承。
 * 2. **`.zcode` 与 `.agents` 是合并而非 fallback。** ZCode 的注释记录了
 *    这个 bug：旧实现把 `.agents` 当 `.zcode` 的 fallback，同层 `.zcode`
 *    只要有一个技能，`.agents` 整根技能就漏掉，形成"模型能执行但 UI 无法引用"
 *    的发现语义分裂。用户级两根同理（`discoverSkills` 里两根都 push）。
 * 3. **过滤嵌套根 + 按 realpath 去重。** 同一目录被不同路径形式扫到时，
 *    同一 SKILL.md 会因路径字符串不同而重复出现；子目录不存在时保留父目录
 *    以兼容非标准布局。
 *
 * 顺序照 ZCode `discoverSkills`：**workspace 祖先链（自身→仓库根）在前，
 * user 根在后**。顺序会决定 realpath 去重的"先到先得"结果，因此不能改。
 */

export interface SkillRootDescriptor {
  /** Canonical worktree root. User-installed skill imports may span directories. */
  workspaceBoundary?: string;
  /** 扫描根绝对路径。 */
  path: string;
  scope: "workspace" | "user" | "plugin";
  /**
   * 根的类型。`agents` 根需要额外的"被 `.zcode` 同名技能覆盖则跳过"判定
   * （ZCode `isUserAgentsSkillCoveredByZcode`），不能只按 scope 区分。
   * 插件根复用 "zcode" 形态参与扫描（同名先到先赢），scope 单独记 "plugin"。
   */
  kind: "zcode" | "agents";
}

const GIT_MARKER = ".git";
const ZCODE_DIR = ".zcode";
const AGENTS_DIR = ".agents";
const SKILLS_DIR = "skills";

/**
 * 全部技能根，顺序即扫描顺序（ZCode `discoverSkills` 同序）：
 * 1. workspacePath 自身及其到 worktree 根的祖先，每层 `.zcode` 后跟 `.agents`；
 * 2. 用户级 `~/.zcode/skills`；
 * 3. 用户级 `~/.agents/skills`。
 */
export async function resolveSkillRoots(
  workspacePath: string,
  options: { homeDirectory: string },
): Promise<SkillRootDescriptor[]> {
  const roots: SkillRootDescriptor[] = [];

  const directories = await resolveAncestorWorkspaceDirectories(workspacePath);
  const workspaceBoundary = await realpath(directories.at(-1)!).catch(() => directories.at(-1)!);
  for (const directory of directories) {
    roots.push(
      {
        path: join(directory, ZCODE_DIR, SKILLS_DIR),
        workspaceBoundary,
        scope: "workspace",
        kind: "zcode",
      },
      {
        path: join(directory, AGENTS_DIR, SKILLS_DIR),
        workspaceBoundary,
        scope: "workspace",
        kind: "agents",
      },
    );
  }

  roots.push(
    {
      path: join(options.homeDirectory, ZCODE_DIR, SKILLS_DIR),
      scope: "user",
      kind: "zcode",
    },
    {
      path: join(options.homeDirectory, AGENTS_DIR, SKILLS_DIR),
      scope: "user",
      kind: "agents",
    },
  );

  // 嵌套过滤在 realpath 之前（ZCode 同顺序）；插件根由服务层追加，不进这里的合并链。
  const standalone = await filterNestedScanRoots(roots);
  return dedupeByRealpath(standalone);
}

/**
 * workspacePath 自身 + 到 worktree 根（含 `.git` 的目录）为止的祖先链。
 * 找不到 `.git` 时只返回 workspacePath 自身（ZCode `resolveAncestorWorkspaceRoots`）。
 */
export async function resolveAncestorWorkspaceDirectories(
  workspacePath: string,
): Promise<string[]> {
  const resolved = resolve(workspacePath);
  const worktreeRoot = findWorktreeRoot(resolved);
  if (!worktreeRoot) return [resolved];

  const directories: string[] = [];
  let current = resolved;
  while (true) {
    directories.push(current);
    if (current === worktreeRoot || current === dirname(current)) break;
    current = dirname(current);
  }
  return directories;
}

/** 从工作目录向上找最近的 `.git`；项目技能根只扫到这一层。 */
export function findWorktreeRoot(workingDirectory: string): string | null {
  let current = workingDirectory;
  while (true) {
    if (existsSync(join(current, GIT_MARKER))) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

/** 规范化用于比较的根路径：反斜杠转正斜杠、去尾部斜杠（ZCode 同实现）。 */
function normalizeScanRootPath(path: string): string {
  return path.replaceAll("\\", "/").replace(/\/+$/, "");
}

/**
 * 去掉会被「已存在」的更深层扫描根完全覆盖的祖先目录。
 *
 * 例子：`/repo/.zcode/skills` 与 `/repo/.zcode/skills/team` 同时作为根时，
 * 后者的内容已经包含在前者的深度优先遍历里，前者被丢弃以免重复扫描。
 * （该判定对标准 `dir/.zcode/skills` 形式的根在实践上不触发；照 ZCode 原样
 * 保留，避免"看起来没用就删掉"引入与 ZCode 不同的边界行为。）
 *
 * 子目录不存在时**保留父目录**，以兼容非标准布局（ZCode 同一取舍）。
 */
async function filterNestedScanRoots(
  roots: readonly SkillRootDescriptor[],
): Promise<SkillRootDescriptor[]> {
  const existing = new Set<string>();
  for (const root of roots) {
    if (existsSync(root.path)) existing.add(normalizeScanRootPath(root.path));
  }
  const normalized = roots.map((root) => normalizeScanRootPath(root.path));

  return roots.filter((root, index) => {
    const current = normalized[index] ?? normalizeScanRootPath(root.path);
    if (!existing.has(current)) return true;
    return !normalized.some((other, otherIndex) => {
      if (otherIndex === index || !existing.has(other)) return false;
      return other.startsWith(`${current}/`);
    });
  });
}

/**
 * 按 realpath 去重：软链 / 大小写 / 尾斜杠差异指向同一目录时只保留第一个。
 * 根不存在或 realpath 失败时退回规范化字符串比较（ZCode 同实现）。
 */
async function dedupeByRealpath(
  roots: readonly SkillRootDescriptor[],
): Promise<SkillRootDescriptor[]> {
  const seen = new Set<string>();
  const result: SkillRootDescriptor[] = [];
  for (const root of roots) {
    let canonical = normalizeScanRootPath(root.path);
    if (existsSync(root.path)) {
      const target = await resolveSkillPath(root.path, root.workspaceBoundary);
      if (!target) continue;
      canonical = normalizeScanRootPath(target);
    }
    if (seen.has(canonical)) continue;
    seen.add(canonical);
    result.push(root);
  }
  return result;
}

export async function resolveSkillPath(path: string, boundary?: string): Promise<string | undefined> {
  const target = await realpath(path).catch(() => undefined);
  if (!target || !boundary) return target;
  const local = relative(boundary, target);
  return local === ".." || local.startsWith(".." + sep) || isAbsolute(local) ? undefined : target;
}
