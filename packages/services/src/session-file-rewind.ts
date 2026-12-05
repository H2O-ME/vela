import { constants, type BigIntStats } from "node:fs";
import { lstat, open, realpath, unlink, type FileHandle } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { acquireFileMutation, resolveWritablePath } from "@vela/agent-core";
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
  uncertain?: boolean;
}

/** checkpoint 里的相对路径必须仍然落在项目根内；越界条目一律视为不安全。 */
export async function resolveCheckpointPath(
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
  const absolute = await resolveWritablePath(rootPath, relativePath).catch(() => null);
  if (!absolute) return null;
  // Checkpoints identify the real project-relative name at write time. A link
  // added later must not redirect recovery, even to a second file in this project.
  const root = await realpath(rootPath).catch(() => null);
  return root !== null && absolute === resolve(root, relativePath) ? absolute : null;
}

class RewindTargetChanged extends Error {}
class RewindWriteInterrupted extends Error {
  constructor(readonly relativePath: string, cause: unknown) {
    super("File rewind interrupted", { cause });
  }
}

function identity(info: BigIntStats): string {
  return String(info.dev) + ":" + String(info.ino);
}

async function checkedContent(handle: FileHandle, expected: string | null): Promise<BigIntStats> {
  const before = await handle.stat({ bigint: true });
  if (!before.isFile() || before.nlink !== 1n || expected === null ||
      before.size !== BigInt(Buffer.byteLength(expected)) ||
      !(await handle.readFile()).equals(Buffer.from(expected))) throw new RewindTargetChanged();
  return before;
}

async function verifyName(root: string, relative: string, path: string, info: BigIntStats): Promise<void> {
  if (await resolveCheckpointPath(root, relative) !== path) throw new RewindTargetChanged();
  const named = await lstat(path, { bigint: true });
  if (!named.isFile() || named.nlink !== 1n || identity(named) !== identity(info) ||
      named.size !== info.size || named.mtimeNs !== info.mtimeNs || named.ctimeNs !== info.ctimeNs) {
    throw new RewindTargetChanged();
  }
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === "ENOENT";
}

export async function previewTurnFileRewind(
  rootPath: string,
  entries: readonly StoredTurnFileCheckpoint[],
  identities?: Map<string, string>,
): Promise<TurnFileRewindPreview> {
  const items: TurnFileChangeItem[] = [];
  const unsafe: TurnFileRewindPreview["unsafe"] = [];

  for (const entry of entries) {
    if (entry.revertedAt !== null) continue;
    if (entry.uncertain) {
      unsafe.push({ relativePath: entry.relativePath, reason: "uncertainWrite" });
      continue;
    }
    const absolute = await resolveCheckpointPath(rootPath, entry.relativePath);
    if (absolute === null) {
      unsafe.push({
        relativePath: entry.relativePath,
        reason: "externalModified",
      });
      continue;
    }
    let handle: FileHandle | undefined;
    try {
      handle = await open(absolute, constants.O_RDONLY | constants.O_NONBLOCK);
      const info = await checkedContent(handle, entry.afterContent);
      await verifyName(rootPath, entry.relativePath, absolute, info);
      identities?.set(entry.relativePath, identity(info));
    } catch (error) {
      if (!(error instanceof RewindTargetChanged) && !missing(error)) throw error;
      unsafe.push({ relativePath: entry.relativePath, reason: missing(error) ? "fileMissing" : "externalModified" });
      continue;
    } finally {
      await handle?.close();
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
  identity?: string;
}

/** Check bytes and write on the same open file. Recreating a deleted file is
 * exclusive so rollback cannot replace a file the user has since created. */
async function replaceChecked(
  root: string, relative: string, expected: string | null, replacement: string | null, expectedId?: string,
): Promise<string | undefined> {
  const path = await resolveCheckpointPath(root, relative);
  if (path === null) throw new RewindTargetChanged();
  let touched = false;
  try {
    const flags = expected === null ? "wx" :
      (replacement === null ? constants.O_RDONLY : constants.O_RDWR) | constants.O_NONBLOCK;
    const handle = await open(path, flags);
    try {
      touched = expected === null;
      const info = expected === null ? await handle.stat({ bigint: true }) : await checkedContent(handle, expected);
      if (expectedId && identity(info) !== expectedId) throw new RewindTargetChanged();
      await verifyName(root, relative, path, info);
      if (replacement === null) {
        await unlink(path);
        touched = true;
        return undefined;
      }
      const bytes = Buffer.from(replacement);
      touched = true;
      for (let offset = 0; offset < bytes.length;) {
        const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset, offset);
        if (!bytesWritten) throw new Error("File rewind write made no progress");
        offset += bytesWritten;
      }
      await handle.truncate(bytes.length);
      await verifyName(root, relative, path, await handle.stat({ bigint: true }));
      return identity(info);
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (touched) throw new RewindWriteInterrupted(relative, error);
    throw error;
  }
}

async function restoreJournal(
  rootPath: string,
  journal: readonly RewindJournalEntry[],
): Promise<string[]> {
  const incomplete: string[] = [];
  for (const entry of [...journal].reverse()) {
    try {
      await replaceChecked(rootPath, entry.relativePath, entry.reverted, entry.previous, entry.identity);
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
  persist?: (preview: TurnFileRewindPreview) => void,
): Promise<TurnFileRewindPreview & { applied: boolean }> {
  const paths = await Promise.all(entries.filter((entry) => entry.revertedAt === null)
    .map((entry) => resolveCheckpointPath(rootPath, entry.relativePath)));
  const release = acquireFileMutation(paths.filter((path): path is string => path !== null));
  try {
    return await rewindLocked(rootPath, entries, persist);
  } finally {
    release();
  }
}

async function rewindLocked(
  rootPath: string, entries: readonly StoredTurnFileCheckpoint[],
  persist?: (preview: TurnFileRewindPreview) => void,
): Promise<TurnFileRewindPreview & { applied: boolean }> {
  const identities = new Map<string, string>();
  const preview = await previewTurnFileRewind(rootPath, entries, identities);
  if (!preview.canApply) return { ...preview, applied: false };

  const ordered = entries
    .filter((entry) => entry.revertedAt === null)
    .sort((left, right) => right.sequence - left.sequence);
  const journal: RewindJournalEntry[] = [];
  let changingPath: string | undefined;

  try {
    for (const entry of ordered) {
      changingPath = entry.relativePath;
      if (entry.afterContent === null) throw new RewindTargetChanged();
      const id = await replaceChecked(rootPath, entry.relativePath, entry.afterContent, entry.beforeContent, identities.get(entry.relativePath));
      journal.push({ relativePath: entry.relativePath, previous: entry.afterContent, reverted: entry.beforeContent, identity: id });
    }
    changingPath = undefined;
    persist?.(preview);
    return { ...preview, applied: true };
  } catch (error) {
    const incomplete = await restoreJournal(rootPath, journal);
    if (error instanceof RewindWriteInterrupted) incomplete.push(error.relativePath);
    if (incomplete.length > 0) {
      const uncertain = new Set(incomplete);
      return {
        applied: false, canApply: false, items: preview.items.filter((item) => !uncertain.has(item.relativePath)),
        unsafe: incomplete.map((relativePath) => ({ relativePath, reason: "uncertainWrite" })),
      };
    }
    if (error instanceof RewindTargetChanged || missing(error)) {
      const latest = await previewTurnFileRewind(rootPath, entries);
      if (changingPath && !latest.unsafe.some((item) => item.relativePath === changingPath)) {
        latest.items = latest.items.filter((item) => item.relativePath !== changingPath);
        latest.unsafe.push({ relativePath: changingPath, reason: "externalModified" });
      }
      return { ...latest, canApply: false, applied: false };
    }
    throw error;
  }
}
