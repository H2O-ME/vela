import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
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
function resolveCheckpointPath(
  rootPath: string,
  relativePath: string,
): string | null {
  if (
    relativePath.length === 0 ||
    relativePath.startsWith("/") ||
    relativePath.includes("\0")
  ) {
    return null;
  }
  const root = resolve(rootPath);
  const absolute = resolve(root, relativePath);
  if (absolute !== root && !absolute.startsWith(root + sep)) return null;
  return absolute;
}

async function readCurrent(absolute: string): Promise<string | null> {
  try {
    return await readFile(absolute, "utf8");
  } catch {
    return null;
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
    const absolute = resolveCheckpointPath(rootPath, entry.relativePath);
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
  absolute: string;
  /** 应用前磁盘内容；null = 文件不存在（撤销时新建了它）。 */
  previous: string | null;
}

async function restoreJournal(
  journal: readonly RewindJournalEntry[],
): Promise<void> {
  for (const entry of [...journal].reverse()) {
    try {
      if (entry.previous === null) await unlink(entry.absolute);
      else await writeFile(entry.absolute, entry.previous, "utf8");
    } catch {
      // 补偿失败只能放弃；原始错误更重要，不能让二次异常覆盖它。
    }
  }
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
      const absolute = resolveCheckpointPath(rootPath, entry.relativePath);
      if (absolute === null)
        throw new Error("file-rewind.path-outside-workspace");
      journal.push({ absolute, previous: await readCurrent(absolute) });
      if (entry.beforeContent === null) {
        await unlink(absolute).catch(() => undefined);
      } else {
        await mkdir(dirname(absolute), { recursive: true });
        await writeFile(absolute, entry.beforeContent, "utf8");
      }
    }
    return { ...preview, applied: true };
  } catch (error) {
    await restoreJournal(journal);
    throw error;
  }
}
