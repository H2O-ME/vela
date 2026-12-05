import { isUtf8 } from "node:buffer";
import { constants } from "node:fs";
import { mkdir, open, realpath, type FileHandle } from "node:fs/promises";
import { dirname } from "node:path";
import { checkFileFreshness, fileContentHash, setReadState } from "../read-state.js";
import type { FileApproval, ToolContext } from "../tool.js";
import { parseArgs, requireString } from "./input.js";
import { resolveWritablePath, toDisplayPath } from "./path.js";

function changed(): Error {
  return new Error("File changed since approval. Read the file again and request approval for the updated change.");
}
export class FileFreshnessError extends Error {}

async function readTarget(path: string, context: ToolContext): Promise<Pick<FileApproval, "before" | "identity">> {
  let handle: FileHandle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { before: null, identity: null };
    throw error;
  }
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) throw new Error("Write and Edit require a regular text file.");
    const metadata = { mtimeMs: stats.mtimeMs, sizeBytes: stats.size };
    const freshness = checkFileFreshness(context.readFileState, path, metadata);
    if (!freshness.ok) throw new FileFreshnessError(freshness.message);
    const bytes = await handle.readFile();
    if (bytes.includes(0) || !isUtf8(bytes)) throw new Error("Write and Edit require UTF-8 text.");
    const check = checkFileFreshness(context.readFileState, path, { ...metadata, contentHash: fileContentHash(bytes) });
    if (!check.ok) throw new FileFreshnessError(check.message);
    const identity = await handle.stat({ bigint: true });
    return { before: bytes.toString("utf8"), identity: String(identity.dev) + ":" + String(identity.ino) };
  } finally {
    await handle.close();
  }
}

export async function prepareFileApproval(args: unknown, context: ToolContext): Promise<FileApproval> {
  const input = parseArgs(args);
  const path = await resolveWritablePath(context.rootPath, requireString(input, "file_path"));
  const target = await readTarget(path, context);
  // The previous contents come from the host. Never use a model-supplied field as the preimage.
  return { path, ...target, detail: { ...input, previousContent: target.before } };
}

const writing = new Set<string>();

/** All built-in writes and rewinds in this Host share the same canonical path locks. */
export function acquireFileMutation(paths: readonly string[]): () => void {
  if (paths.some((path) => writing.has(path))) throw new Error("Another operation is changing this file. Try again when it finishes.");
  for (const path of paths) writing.add(path);
  return () => { for (const path of paths) writing.delete(path); };
}

export async function persistFileChange(
  context: ToolContext, inputPath: string, target: FileApproval, after: string,
): Promise<string> {
  const bytes = Buffer.from(after, "utf8");
  if (after.includes("\0") || bytes.toString("utf8") !== after) throw new Error("Write and Edit require UTF-8 text.");
  const path = await resolveWritablePath(context.rootPath, inputPath);
  if (path !== target.path) throw changed();
  const release = acquireFileMutation([path]);
  let handle: FileHandle | undefined;
  try {
    const relativePath = toDisplayPath(await realpath(context.rootPath), path);
    if (target.before === null) await mkdir(dirname(path), { recursive: true });
    if ((await resolveWritablePath(context.rootPath, inputPath)) !== path) throw changed();
    const change = { relativePath, before: target.before, after };
    if (target.before !== null) {
      handle = await open(path, "r+");
      const info = await handle.stat({ bigint: true });
      if (info.nlink > 1n || target.identity !== String(info.dev) + ":" + String(info.ino)) throw changed();
      const previous = await handle.readFile();
      if (!previous.equals(Buffer.from(target.before, "utf8"))) throw changed();
    }
    context.signal.throwIfAborted();
    if (target.before !== after) {
      const failed = context.prepareFileChange?.(change);
      // New targets use exclusive creation. Existing targets are checked and written
      // through the same descriptor so a replacement cannot redirect this overwrite.
      try {
        handle ??= await open(path, "wx");
      } catch (error) {
        failed?.("unchanged");
        throw error;
      }
      try {
        let offset = 0;
        while (offset < bytes.length) {
          const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset, offset);
          if (bytesWritten === 0) throw new Error("File write made no progress.");
          offset += bytesWritten;
        }
        await handle.truncate(bytes.length);
      } catch (error) {
        failed?.("uncertain");
        throw error;
      }
      context.recordFileChange?.(change);
    }
    if (!handle) throw changed();
    const stats = await handle.stat();
    setReadState(context.readFileState, {
      path, mtimeMs: stats.mtimeMs, sizeBytes: stats.size, contentHash: fileContentHash(bytes), isPartialView: false,
    });
    return relativePath;
  } finally {
    try {
      await handle?.close();
    } finally {
      release();
    }
  }
}
