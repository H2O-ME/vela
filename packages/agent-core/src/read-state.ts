import { normalize } from "node:path";
import { createHash } from "node:crypto";

/**
 * 会话级"文件已读状态"。
 *
 * 对齐 ZCode `core/src/tool/read-file-state.ts` + `handlers/edit.ts` 的
 * `getEditableReadStateFailure`：
 *
 * - 已存在的文件必须先 `Read` 才能 `Write`/`Edit`；
 * - 只读了部分视图（offset/limit）不算"读过"，因为编辑需要完整上下文；
 * - 读取后文件被外部改动（mtime 前进或大小变化）即判 stale，必须重读。
 *
 * 为什么这不是"多余的限制"：模型经常基于几分钟前读到的内容发编辑指令，
 * 期间 linter、用户或另一个工具已经改过文件。没有这层检查，Edit 会按旧
 * 内容算出错误的替换结果，Write 会静默覆盖别人的修改。
 *
 * 完整读取时保留内容指纹，能识别同大小、同时间戳的外部修改。
 */

export interface ReadFileStateEntry {
  /** 规范化后的绝对路径，作为 map key 的来源。 */
  path: string;
  mtimeMs: number;
  sizeBytes: number;
  contentHash?: string;
  /** 只读了部分视图（存在 offset/limit 或未读到文件末尾）。 */
  isPartialView: boolean;
}

export type ReadFileStateMap = Map<string, ReadFileStateEntry>;

/** Callers use realpath for existing files, including Windows case-sensitive folders. */
export function readStateKey(filePath: string): string {
  return normalize(filePath);
}

export function fileContentHash(content: Uint8Array | string): string {
  return createHash("sha256").update(content).digest("hex");
}

/**
 * 写入/覆盖一条状态。
 *
 * 先删再写，让 Map 的遍历顺序等于最近读取顺序（ZCode 同款做法）。
 */
export function setReadState(map: ReadFileStateMap, entry: ReadFileStateEntry): void {
  const key = readStateKey(entry.path);
  map.delete(key);
  map.set(key, entry);
}

export function getReadState(
  map: ReadFileStateMap,
  filePath: string,
): ReadFileStateEntry | undefined {
  return map.get(readStateKey(filePath));
}

/**
 * 判断当前文件是否已偏离上次读取。
 *
 * 大小变化直接判定过期；有内容指纹时比较字节，否则使用文件时间戳。
 */
export function isReadStateStale(
  entry: ReadFileStateEntry,
  current: { mtimeMs: number; sizeBytes: number; contentHash?: string },
): boolean {
  if (current.sizeBytes !== entry.sizeBytes) return true;
  if (current.contentHash && entry.contentHash) return current.contentHash !== entry.contentHash;
  return current.mtimeMs !== entry.mtimeMs;
}

export function createReadStateEntry(input: {
  path: string;
  mtimeMs: number;
  sizeBytes: number;
  contentHash?: string;
  isPartialView: boolean;
}): ReadFileStateEntry {
  return {
    path: input.path,
    mtimeMs: input.mtimeMs,
    sizeBytes: input.sizeBytes,
    ...(input.contentHash ? { contentHash: input.contentHash } : {}),
    isPartialView: input.isPartialView,
  };
}

/** 文案逐字照 ZCode `handlers/edit.ts` / `handlers/write.ts`。 */
export const FILE_NOT_READ_MESSAGE = "File has not been read yet. Read it first before writing to it.";
export const FILE_STALE_MESSAGE =
  "File has been modified since read, either by the user or by a linter. Read it again before attempting to write it.";

/**
 * 写前检查：文件是否已完整读过且未过期。
 *
 * 只在文件**已存在**时调用；新建文件不需要先读（ZCode 同款）。
 */
export function checkFileFreshness(
  map: ReadFileStateMap,
  path: string,
  current: { mtimeMs: number; sizeBytes: number; contentHash?: string },
): { ok: true } | { ok: false; message: string } {
  const entry = getReadState(map, path);
  if (!entry || entry.isPartialView) return { ok: false, message: FILE_NOT_READ_MESSAGE };
  if (isReadStateStale(entry, current)) return { ok: false, message: FILE_STALE_MESSAGE };
  return { ok: true };
}
