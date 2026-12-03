import { readFile, unlink, writeFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { resolveWritablePath } from "@vela/agent-core";
import type {
  TurnFileCheckpoint,
  TurnFileChangeItem,
  TurnFileRewindPreview,
} from "@vela/shared";

/**
 * 轮级文件撤销（照 ZCode `runtime/methods/file-rewind.ts`）。
 *
 * 不是 git 操作：按 checkpoint 的 before 内容逐个回写。预检必须证明
 * "磁盘上的内容仍是本轮写完时留下的那份"，否则回写会覆盖用户在轮后做的
 * 修改。任一文件不安全就整轮拒绝（ZCode `canApply = safe > 0 && unsafe == 0`），
 * 不做"部分撤销"——半还原的工作区比不还原更难恢复。
 */

export interface StoredTurnFileCheckpoint extends TurnFileCheckpoint {
  revertedAt: number | null;
}

/** checkpoint 里的相对路径必须仍然落在项目根内；越界条目一律视为不安全。 */
async function resolveCheckpointPath(
  rootPath: string,
  relativePath: string,
): Promise<string | null> {
  if (
    relativePath.length === 0 ||
    isAbsolute(relativePath) ||
    relativePath.includes("\0")
  ) {
    return null;
  }
  return resolveWritablePath(rootPath, relativePath).catch(() => null);
}

async function readCurrent(absolute: string): Promise<string | null> {
  try {
    return await readFile(absolute, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function previewTurnFileRewind(
  rootPath: string,
  entries: readonly StoredTurnFileCheckpoint[],
): Promise<TurnFileRewindPreview> {
  const items: TurnFileChangeItem[] = [];
  const unsafe: TurnFileRewindPreview["unsafe"] = [];

  for (const entry of entries) {
    if (entry.revertedAt !== null) continue;
    const absolute = await resolveCheckpointPath(rootPath, entry.relativePath);
    if (absolute === null) {
      unsafe.push({
        relativePath: entry.relativePath,
        reason: "externalModified",
      });
      continue;
    }
    const current = await readCurrent(absolute);
    if (current === null) {
      // 本轮新建、现在已不存在的文件没有可还原的内容；这是"文件缺失"，
      // 不是外部修改，原因要能区分，用户才知道该去看什么。
      unsafe.push({ relativePath: entry.relativePath, reason: "fileMissing" });
      continue;
    }
    if (current !== entry.afterContent) {
      unsafe.push({
        relativePath: entry.relativePath,
        reason: "externalModified",
      });
      continue;
    }
    items.push({
      relativePath: entry.relativePath,
      additions: entry.additions,
      deletions: entry.deletions,
    });
  }

  return { items, unsafe, canApply: items.length > 0 && unsafe.length === 0 };
}

interface RewindJournalEntry {
  relativePath: string;
  previous: string;
  reverted: string | null;
}

async function restoreJournal(
  rootPath: string,
  journal: readonly RewindJournalEntry[],
): Promise<string[]> {
  const incomplete: string[] = [];
  for (const entry of [...journal].reverse()) {
    try {
      const absolute = await resolveWritablePath(rootPath, entry.relativePath);
      if ((await readCurrent(absolute)) !== entry.reverted) {
        incomplete.push(entry.relativePath);
        continue;
      }
      await writeFile(absolute, entry.previous, { encoding: "utf8", flag: entry.reverted === null ? "wx" : "w" });
    } catch {
      incomplete.push(entry.relativePath);
    }
  }
  return incomplete;
}

/**
 * 按逆序回放 checkpoint。失败时用 journal 把已经写过的文件还原到应用前状态，
 * 避免留下"撤销到一半"的工作区。
 */
export async function applyTurnFileRewind(
  rootPath: string,
  entries: readonly StoredTurnFileCheckpoint[],
): Promise<TurnFileRewindPreview & { applied: boolean }> {
  const preview = await previewTurnFileRewind(rootPath, entries);
  if (!preview.canApply) return { ...preview, applied: false };

  const ordered = entries
    .filter((entry) => entry.revertedAt === null)
    .sort((left, right) => right.sequence - left.sequence);
  const journal: RewindJournalEntry[] = [];

  try {
    for (const entry of ordered) {
      const absolute = await resolveCheckpointPath(rootPath, entry.relativePath);
      if (absolute === null)
        throw new Error("file-rewind.path-outside-workspace");
      const previous = await readCurrent(absolute);
      if (previous === null || previous !== entry.afterContent) {
        throw new Error("文件已在撤销期间发生变化：" + entry.relativePath);
      }
      if (entry.beforeContent === null) {
        await unlink(absolute);
      } else {
        await writeFile(absolute, entry.beforeContent, "utf8");
      }
      journal.push({ relativePath: entry.relativePath, previous, reverted: entry.beforeContent });
    }
    return { ...preview, applied: true };
  } catch (error) {
    const incomplete = await restoreJournal(rootPath, journal);
    if (incomplete.length > 0) {
      throw new Error("撤销中断，请检查这些文件的当前内容：" + incomplete.join("、"), { cause: error });
    }
    throw error;
  }
}
