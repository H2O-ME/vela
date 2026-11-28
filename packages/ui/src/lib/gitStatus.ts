import { t } from "../i18n/messages.js";

/**
 * 文件树 Git 状态装饰（照 ZCode `workspace-file-tree/statusStyles.ts`）。
 *
 * 输入是 `git status --porcelain=v1 -z` 的两字符 code；输出是 UI 的六种闭集。
 * 目录行不显示字母，而是聚合所有后代的唯一状态，取优先级最高的一个着色。
 */

export type WorkspaceFileGitStatus =
  | "modified"
  | "added"
  | "deleted"
  | "renamed"
  | "untracked"
  | "ignored";

const STATUS_PRIORITY: readonly WorkspaceFileGitStatus[] = [
  "modified",
  "added",
  "deleted",
  "renamed",
  "untracked",
  "ignored",
];

export function resolveWorkspaceFileGitStatus(
  porcelainCode: string,
): WorkspaceFileGitStatus | null {
  const code = porcelainCode.trim();
  if (code.length === 0) return null;
  if (code === "??") return "untracked";
  if (code === "!!") return "ignored";
  if (code.includes("R") || code.includes("C")) return "renamed";
  if (code.includes("D")) return "deleted";
  if (code.includes("A")) return "added";
  if (code.includes("M") || code.includes("U")) return "modified";
  return "modified";
}

export function getGitStatusIndicator(status: WorkspaceFileGitStatus): string {
  switch (status) {
    case "modified":
      return "M";
    case "added":
      return "A";
    case "deleted":
      return "D";
    case "renamed":
      return "R";
    case "untracked":
      return "U";
    case "ignored":
      return "!";
  }
}

export function getGitStatusLabel(status: WorkspaceFileGitStatus): string {
  switch (status) {
    case "modified":
      return t("git.kind.modified");
    case "added":
      return t("git.kind.added");
    case "deleted":
      return t("git.kind.deleted");
    case "renamed":
      return t("git.kind.renamed");
    case "untracked":
      return t("git.section.untracked");
    case "ignored":
      return t("workspaceFileTree.gitStatus.ignored");
  }
}

export function getGitStatusTextClassName(
  status: WorkspaceFileGitStatus,
): string {
  switch (status) {
    case "added":
    case "untracked":
      return "text-[var(--color-git-added)]";
    case "deleted":
      return "text-[var(--color-git-deleted)]";
    case "renamed":
      return "text-[var(--color-git-renamed)]";
    case "modified":
      return "text-[var(--color-git-modified)]";
    case "ignored":
      return "text-[var(--color-foreground-subtlest)]";
  }
}

export function getGitStatusDotClassName(
  status: WorkspaceFileGitStatus,
): string {
  switch (status) {
    case "added":
    case "untracked":
      return "bg-[var(--color-git-added)]";
    case "deleted":
      return "bg-[var(--color-git-deleted)]";
    case "renamed":
      return "bg-[var(--color-git-renamed)]";
    case "modified":
      return "bg-[var(--color-git-modified)]";
    case "ignored":
      return "bg-[var(--color-foreground-subtlest)]";
  }
}

export interface WorkspaceGitStatusIndex {
  /** 文件相对路径 → 状态。 */
  fileStatus: Map<string, WorkspaceFileGitStatus>;
  /** 目录相对路径（"" 是根）→ 后代状态去重并按优先级排序。 */
  directoryStatuses: Map<string, WorkspaceFileGitStatus[]>;
}

function parentDirectories(path: string): string[] {
  const result: string[] = [];
  let index = path.lastIndexOf("/");
  while (index > 0) {
    const parent = path.slice(0, index);
    result.push(parent);
    index = parent.lastIndexOf("/");
  }
  result.push("");
  return result;
}

export function buildWorkspaceGitStatusIndex(
  files: readonly { path: string; status: string }[],
): WorkspaceGitStatusIndex {
  const fileStatus = new Map<string, WorkspaceFileGitStatus>();
  const directorySets = new Map<string, Set<WorkspaceFileGitStatus>>();

  for (const file of files) {
    const status = resolveWorkspaceFileGitStatus(file.status);
    if (status === null) continue;
    const path = file.path.split("\\").join("/");
    fileStatus.set(path, status);
    for (const directory of parentDirectories(path)) {
      let set = directorySets.get(directory);
      if (!set) {
        set = new Set();
        directorySets.set(directory, set);
      }
      set.add(status);
    }
  }

  const directoryStatuses = new Map<string, WorkspaceFileGitStatus[]>();
  for (const [directory, statuses] of directorySets) {
    directoryStatuses.set(
      directory,
      STATUS_PRIORITY.filter((status) => statuses.has(status)),
    );
  }
  return { fileStatus, directoryStatuses };
}
