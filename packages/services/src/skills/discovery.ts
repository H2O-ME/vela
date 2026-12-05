import { lstat, readdir, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { resolveSkillPath } from "./roots.js";
import {
  MAX_SKILL_SCAN_DEPTH,
  SKILL_FILE_NAME,
  shouldWalkSkillDirectoryEntry,
} from "@vela/shared";

/**
 * 技能目录扫描。
 *
 * ZCode 有**两套**扫描器，用途不同，Vela 两套都要：
 *
 * 1. **有界 DFS**（`packages/services/src/skills/skillDiscoveryWalk.ts`）：
 *    桌面端 `skills.list` 用。支持分组目录（`root/<group>/<name>/SKILL.md`），
 *    跳过内容目录、限深 8 层、软链按 realpath 去重。→ `walkSkillMarkdownPaths`
 * 2. **根 + 一层子目录**（`apps/zcode-cli/packages/adapters/src/skills/scan.ts`）：
 *    agent 端 `Skill` 工具用。只认 `root/SKILL.md` 与 `root/<name>/SKILL.md`，
 *    并带一条信任边界——插件技能拒绝跟随任何符号链接（Vela 无插件，但
 *    `followSymbolicLinks` 选项保留，用户级技能根的软链导入是支持功能）。
 *    → `scanSkillFilesUnderRoot`
 *
 * 两套并存不是重复：桌面端要"尽量列全"，agent 端要"加载快且边界清楚"。
 * ZCode 明确写了这个分工，Vela 照搬，不合并成一套。
 */

export interface WalkSkillMarkdownOptions {
  workspaceBoundary?: string;
  /** readdir / stat 失败时回调；不传则静默跳过该目录，调用方按需收集诊断。 */
  onError?: (path: string, error: unknown) => void;
  /** 命中 SKILL.md 后不再进入其子目录（插件入口语义；Vela 当前未使用）。 */
  stopAtSkill?: boolean;
}

/**
 * 自根目录起深度优先遍历，产出每个 `SKILL.md` 的绝对路径。
 *
 * 受 `@vela/shared` 的扫描策略约束：
 * - 跳过 `node_modules` 等内容目录与（除 `.system` 外的）点目录；
 * - 限制最大深度（`MAX_SKILL_SCAN_DEPTH`），作为超深目录链的兜底刹车；
 * - 仅对**软链接目录**按 realpath 去重，避免 Windows junction / 环路造成
 *   重复或无限扫描（普通目录树不会成环，热路径上不额外 realpath）。
 */
export async function* walkSkillMarkdownPaths(
  rootPath: string,
  options: WalkSkillMarkdownOptions = {},
): AsyncGenerator<string> {
  const stack: Array<{ dir: string; depth: number }> = [
    { dir: rootPath, depth: 0 },
  ];
  const visitedSymlinkTargets = new Set<string>();

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    const { dir, depth } = current;

    let entries;
    try {
      const target = options.workspaceBoundary ? await resolveSkillPath(dir, options.workspaceBoundary) : dir;
      if (!target) continue;
      entries = await readdir(target, { withFileTypes: true });
    } catch (error) {
      options.onError?.(dir, error);
      continue;
    }

    let hasSkillFile = false;
    const childDirectories: string[] = [];
    const childSymlinks: string[] = [];
    for (const entry of entries) {
      // 普通文件或指向文件的软链命名为 SKILL.md 都视为技能定义。
      if (entry.name === SKILL_FILE_NAME && !entry.isDirectory()) {
        hasSkillFile = true;
        continue;
      }
      if (!shouldWalkSkillDirectoryEntry(entry.name)) continue;
      const entryPath = join(dir, entry.name);
      if (entry.isDirectory()) childDirectories.push(entryPath);
      else if (entry.isSymbolicLink()) childSymlinks.push(entryPath);
    }

    if (hasSkillFile) {
      yield join(dir, SKILL_FILE_NAME);
      // 与 agent 端的单技能边界一致：子技能须另行声明，
      // 避免页面列出不可加载的技能。
      if (options.stopAtSkill) continue;
    }

    if (depth >= MAX_SKILL_SCAN_DEPTH) continue;

    for (const childDirectory of childDirectories) {
      stack.push({ dir: childDirectory, depth: depth + 1 });
    }

    // 软链目录：先确认指向目录、再按 realpath 去重，避免 junction / 环路。
    for (const childSymlink of childSymlinks) {
      let targetStat;
      try {
        targetStat = await stat(childSymlink);
      } catch (error) {
        options.onError?.(childSymlink, error);
        continue;
      }
      if (!targetStat.isDirectory()) continue;
      const canonical = await realpath(childSymlink).catch(() => childSymlink);
      if (visitedSymlinkTargets.has(canonical)) continue;
      visitedSymlinkTargets.add(canonical);
      stack.push({ dir: childSymlink, depth: depth + 1 });
    }
  }
}

// ---------------------------------------------------------------------------
// agent 端扫描器（照 ZCode `adapters/src/skills/scan.ts`）
// ---------------------------------------------------------------------------

export interface ScanSkillFilesOptions {
  /**
   * 是否跟随符号链接（目录级与文件级），默认 true。
   *
   * 用户级技能根的 symlink 导入是受支持功能，因此默认跟随；
   * `false` 是插件作用域的信任边界（拒绝链接即拒绝逃逸，无需判定指向）。
   */
  followSymbolicLinks?: boolean;
  /** 根自身是技能时停止，不探测其附属目录（单技能入口）。 */
  stopAtSkill?: boolean;
}

/**
 * 根目录下所有真实存在的 `SKILL.md` 绝对路径（含根自身）。
 *
 * 错误契约照 ZCode：只吞「常态缺失」——路径不存在（ENOENT）或不是目录时
 * 返回空数组；其余错误（EACCES 权限、EMFILE）**必须向上抛**，由调用方决定
 * 发 `skill_scan_failed` 诊断还是优雅降级。外层吞掉一切会让权限错误退化成
 * 静默空列表，诊断成为死代码。
 */
export async function scanSkillFilesUnderRoot(
  rootPath: string,
  options: ScanSkillFilesOptions = {},
): Promise<string[]> {
  const followSymlinks = options.followSymbolicLinks ?? true;
  // 根自身是链接（含 junction）时不跟随就不进入。
  if (!followSymlinks && (await isSymbolicLink(rootPath))) return [];
  if ((await pathKind(rootPath)) !== "directory") return [];

  const files: string[] = [];
  const own = join(rootPath, SKILL_FILE_NAME);
  // 根自身无 SKILL.md 是常态，继续扫一层子目录。
  if (await isLoadableSkillFile(own, followSymlinks)) {
    files.push(own);
    // 单技能的 scripts、agents 等附属目录不是隐式入口，避免额外发现与无效 IO。
    if (options.stopAtSkill) return files;
  }

  let entries;
  try {
    entries = await readdir(rootPath, { withFileTypes: true });
  } catch (error) {
    throwIfUnexpectedScanError(error);
    return files;
  }

  for (const entry of entries) {
    const walkable =
      entry.isDirectory() || (followSymlinks && entry.isSymbolicLink());
    if (!walkable) continue;
    if (!shouldWalkSkillDirectoryEntry(entry.name)) continue;
    // 子目录命中的路径必须校验文件真实存在：分类目录（如 skills/engineering/）
    // 不是技能目录，拼出来的路径不存在。不校验会把"不存在的技能"算进来。
    const candidate = join(rootPath, entry.name, SKILL_FILE_NAME);
    if (await isLoadableSkillFile(candidate, followSymlinks))
      files.push(candidate);
  }
  return files;
}

/**
 * SKILL.md 候选的可加载判定：真实文件才收录。
 * 不跟随链接时符号链接文件（含 junction）一律拒绝——文件级逃逸
 * （`SKILL.md -> 外部任意文件`）的防线。
 */
async function isLoadableSkillFile(
  path: string,
  followSymlinks: boolean,
): Promise<boolean> {
  if (!followSymlinks && (await isSymbolicLink(path))) return false;
  return (await pathKind(path)) === "file";
}

async function pathKind(
  path: string,
): Promise<"file" | "directory" | "other" | "missing"> {
  const info = await stat(path).catch((error) => {
    throwIfUnexpectedScanError(error);
    return null;
  });
  if (!info) return "missing";
  if (info.isFile()) return "file";
  if (info.isDirectory()) return "directory";
  return "other";
}

/**
 * 判断路径本身是否为符号链接。
 *
 * 必须用 `lstat`（不跟随链接），`stat` 会把链接解引用后判成普通文件 / 目录，
 * 这条信任边界就失效了。Windows junction 与目录软链在 `lstat` 下同样返回 true
 * （ZCode `scan.ts` 的注释明确记录了这一点）。
 */
async function isSymbolicLink(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isSymbolicLink();
  } catch {
    return false;
  }
}

/** ENOENT（路径不存在）是扫描常态，吞掉；其余错误（EACCES 等）向上抛。 */
function throwIfUnexpectedScanError(error: unknown): void {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  ) {
    return;
  }
  throw error;
}
