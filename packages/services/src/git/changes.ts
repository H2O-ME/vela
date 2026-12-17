import { lstat, open, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { GitFileChange, GitSourceId } from "@vela/shared";

interface Counts { added: number; removed: number }

// --numstat -z 保留路径中的制表符和换行。重命名是空路径 + 旧路径 + 新路径。
function parseNumstat(raw: string) {
  const stats = new Map<string, Counts>();
  const entries = raw.split("\0");
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    const first = entry.indexOf("\t");
    const second = entry.indexOf("\t", first + 1);
    if (first < 0 || second < 0) continue;
    const path = entry.slice(second + 1) || entries[i += 2];
    if (!path) continue;
    stats.set(path, {
      added: Number(entry.slice(0, first)) || 0,
      removed: Number(entry.slice(first + 1, second)) || 0,
    });
  }
  return stats;
}

/** 未跟踪文件只统计工作区内部、预算内的普通文本。链接和目录不读取内容。 */
async function untrackedLines(root: string, path: string, budget: { bytes: number; files: number }) {
  if (budget.bytes <= 0 || budget.files-- <= 0) return 0;
  const target = resolve(root, path);
  const info = await lstat(target);
  if (!info.isFile() || info.size > Math.min(budget.bytes, 512 * 1024) || !info.size) return 0;
  const resolved = await realpath(target);
  const local = relative(root, resolved);
  if (local === ".." || local.startsWith(`..${sep}`) || isAbsolute(local)) return 0;
  budget.bytes -= info.size;
  const handle = await open(resolved, "r");
  try {
    const buf = Buffer.alloc(info.size);
    const { bytesRead } = await handle.read(buf, 0, info.size, 0);
    if (!bytesRead || bytesRead !== info.size || buf.includes(0)) return 0;
    let lines = buf[bytesRead - 1] === 10 ? 0 : 1;
    for (const byte of buf) if (byte === 10) lines++;
    return lines;
  } finally {
    await handle.close();
  }
}

export async function buildGitChanges(
  rootPath: string,
  files: readonly { path: string; status: string }[],
  raw: Record<GitSourceId, string>,
): Promise<GitFileChange[]> {
  const root = await realpath(rootPath);
  const stats = { staged: parseNumstat(raw.staged), unstaged: parseNumstat(raw.unstaged) };
  const budget = { bytes: 4 * 1024 * 1024, files: 128 };
  const changes: GitFileChange[] = [];
  for (const { path, status } of files) {
    if (status === "??") {
      const added = await untrackedLines(root, path, budget).catch(() => 0);
      changes.push({ path, status, sourceId: "unstaged", added, removed: 0 });
      continue;
    }
    if (status.includes("U") || status === "AA" || status === "DD") {
      changes.push({ path, status: "U", sourceId: "unstaged", added: 0, removed: 0 });
      continue;
    }
    for (const sourceId of ["unstaged", "staged"] as const) {
      const code = status[sourceId === "staged" ? 0 : 1];
      if (!code || code === " ") continue;
      const counts = stats[sourceId].get(path) ?? { added: 0, removed: 0 };
      changes.push({ path, status: code, sourceId, ...counts });
    }
  }
  return changes;
}
