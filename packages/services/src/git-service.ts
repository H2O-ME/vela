import { isAbsolute, normalize, relative, resolve, sep } from "node:path";
import { stat } from "node:fs/promises";
import type { GitChangesResult, GitSourceId } from "@vela/shared";
import { buildGitChanges } from "./git/changes.js";
import { buildBaseEnv, ProcessSpawnError, runProcess, type RunProcessResult } from "./process.js";

/**
 * Git 服务。
 *
 * 全部通过 `git` 可执行文件完成，不引入 git 库：
 * - 用户本地 git 版本、配置、credential helper 就是他期望的行为；
 * - 纯 CLI 调用没有额外原生依赖（这是本项目的硬约束，见 db/client.ts 说明）；
 * - 与 ZCode 的选择一致（`git/repo/gitCliRepo.ts`）。
 *
 * 安全边界：所有参数都是字面量常量或经过校验的数据，`runProcess` 只接受
 * args 数组、不经过 shell，因此仓库路径即便含空格或引号也不会被解释成命令。
 */

export interface GitFileStatus {
  path: string;
  status: string;
}

export interface GitStatusResult {
  isRepository: boolean;
  branch: string | null;
  files: GitFileStatus[];
}

const GIT_TIMEOUT_MS = 15_000;

export class GitService {
  async status(rootPath: string): Promise<GitStatusResult> {
    const inside = await this.run(rootPath, ["rev-parse", "--is-inside-work-tree", "--show-prefix"]);
    if (inside.exitCode !== 0 && !inside.stderr.includes("not a git repository")) {
      throw gitError(inside);
    }
    const firstLine = inside.stdout.indexOf("\n");
    if (inside.stdout.slice(0, firstLine).trim() !== "true") {
      return { isRepository: false, branch: null, files: [] };
    }
    const prefix = inside.stdout.slice(firstLine + 1).replace(/\r?\n$/u, "");

    const branchResult = await this.run(rootPath, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
    const branch = branchResult.exitCode === 0 ? branchResult.stdout.trim() : null;

    // -z 用 NUL 分隔，路径含空格/引号时也不会被错误切分。
    const statusResult = await this.run(rootPath, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", "."]);
    if (statusResult.exitCode !== 0 || statusResult.outputTruncated) throw gitError(statusResult);
    return {
      isRepository: true,
      branch: branch === "HEAD" ? null : branch,
      files: parsePorcelainZ(statusResult.stdout, prefix),
    };
  }

  async getChanges(rootPath: string): Promise<GitChangesResult> {
    const { branch, files } = await this.status(rootPath);
    if (!files.length) return { branch, changes: [] };
    const stats = async (staged: boolean) => {
      const result = await this.run(rootPath, [
        "diff", ...(staged ? ["--cached"] : []), "--numstat", "-z", "--relative", "--find-renames",
        "--no-ext-diff", "--no-textconv", "--", ".",
      ]);
      if (result.exitCode !== 0 || result.outputTruncated) throw gitError(result);
      return result.stdout;
    };
    const [unstaged, staged] = await Promise.all([stats(false), stats(true)]);
    return { branch, changes: await buildGitChanges(rootPath, files, { unstaged, staged }) };
  }

  async diff(rootPath: string, path?: string, sourceId?: GitSourceId): Promise<{ patch: string }> {
    const pathspec = path ? relative(rootPath, assertInsideRoot(rootPath, path)).split(sep).join("/") || "." : ".";
    const args = ["--literal-pathspecs", "diff", ...(sourceId === "staged" ? ["--cached"] : []), "--relative", "--no-color", "--no-ext-diff", "--no-textconv", "--", pathspec];

    const result = await this.run(rootPath, args);
    if (result.exitCode !== 0 || result.outputTruncated) {
      throw gitError(result);
    }

    // 未跟踪文件不出现在 git diff 里，但用户通常期望看到它们；
    // 因此额外拼接一份 "no index" diff，让 Review 面板不出现"改了却看不到"的困惑。
    const untracked = sourceId === "staged" ? "" : await this.untrackedDiff(rootPath, pathspec);
    return { patch: [result.stdout, untracked].filter(Boolean).join("\n") };
  }

  private async untrackedDiff(rootPath: string, pathspec: string): Promise<string> {
    const listed = await this.run(rootPath, ["--literal-pathspecs", "ls-files", "--others", "--exclude-standard", "-z", "--", pathspec]);
    if (listed.exitCode !== 0 || listed.outputTruncated) throw gitError(listed);

    const paths = listed.stdout.split("\0").filter((entry) => entry.length > 0);
    const sections: string[] = [];

    // 上限 20 个文件：未跟踪文件可能极多（例如刚 clone 的大目录），
    // 逐个 diff 会让响应变得很慢，且用户此时更需要的是列表而非全文 diff。
    for (const entry of paths.slice(0, 20)) {
      const diff = await this.run(rootPath, [
        "diff",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--no-index",
        "--",
        "/dev/null",
        entry,
      ]);
      if (diff.outputTruncated || (diff.exitCode !== 0 && diff.exitCode !== 1)) throw gitError(diff);
      if (diff.stdout.trim().length > 0) sections.push(diff.stdout);
    }

    return sections.join("\n");
  }

  private async run(cwd: string, args: readonly string[]) {
    try {
      return await runProcess({
        executable: "git", args, cwd, timeoutMs: GIT_TIMEOUT_MS,
        env: { ...buildBaseEnv(), LC_ALL: "C" },
      });
    } catch (error) {
      if (error instanceof ProcessSpawnError && (error.cause as NodeJS.ErrnoException)?.code === "ENOENT") {
        if (!(await stat(cwd).catch(() => null))?.isDirectory()) throw new Error("项目目录不存在或无法访问。");
        throw new Error("未找到 Git。请安装 Git 并将其加入 PATH，然后重新启动 Vela。");
      }
      throw error;
    }
  }
}

function gitError(result: RunProcessResult): Error {
  if (result.timedOut) return new Error("Git 操作超时。");
  if (result.outputTruncated) return new Error("Git 输出超过了可显示的大小。");
  return new Error(result.stderr.trim() || "Git 操作失败。");
}

/**
 * 解析 `git status --porcelain=v1 -z`。
 *
 * -z 格式下重命名条目会输出两段：`R  new\0old\0`，必须成对消费，
 * 否则后续所有条目都会错位——这是最容易写错的地方。
 */
function parsePorcelainZ(raw: string, prefix: string): GitFileStatus[] {
  const parts = raw.split("\0");
  const files: GitFileStatus[] = [];

  for (let index = 0; index < parts.length; index += 1) {
    const entry = parts[index];
    if (!entry || entry.length < 4) continue;

    const code = entry.slice(0, 2);
    const path = entry.slice(3);

    if (/[RC]/u.test(code)) {
      // 下一段是被重命名/复制的原路径；消费掉以保证步进正确。
      index += 1;
    }
    if (path.startsWith(prefix)) files.push({ path: path.slice(prefix.length), status: code });
  }

  return files;
}

/** 供其他服务复用的路径校验：确保操作目标位于工作区内。 */
export function assertInsideRoot(rootPath: string, targetPath: string): string {
  const root = normalize(resolve(rootPath));
  const target = isAbsolute(targetPath)
    ? normalize(targetPath)
    : normalize(resolve(root, targetPath));

  const local = relative(root, target);
  if (local === ".." || local.startsWith(".." + sep) || isAbsolute(local)) {
    throw new Error("path.outside-workspace");
  }
  return target;
}
