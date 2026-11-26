import { normalize } from "node:path";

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
 * 与 ZCode 的差异：ZCode 在"完整读取且内容未变"时允许放宽 mtime 检查，
 * 并在 entry 里保存 content 用于比较；Vela 暂不保存文件正文（避免把大文件
 * 常驻内存），因此只看 mtime/size。对桌面单用户场景，误报的代价是"再读一次"，
 * 比漏报（覆盖用户修改）低得多。
 */

export interface ReadFileStateEntry {
  /** 规范化后的绝对路径，作为 map key 的来源。 */
  path: string;
  mtimeMs: number;
  sizeBytes: number;
  /** 只读了部分视图（存在 offset/limit 或未读到文件末尾）。 */
  isPartialView: boolean;
}

export type ReadFileStateMap = Map<string, ReadFileStateEntry>;

/** 路径比较键：Windows 大小写不敏感，且统一分隔符。 */
export function readStateKey(filePath: string): string {
  const normalized = normalize(filePath).split("\\").join("/");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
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
 * mtime 用整数毫秒比较，避免同一毫秒内的写入被误判为"未变化"；
 * 大小变化一律判 stale（复制/替换文件时 mtime 可能不变）。
 */
export function isReadStateStale(
  entry: ReadFileStateEntry,
  current: { mtimeMs: number; sizeBytes: number },
): boolean {
  if (current.sizeBytes !== entry.sizeBytes) return true;
  return Math.floor(current.mtimeMs) > Math.floor(entry.mtimeMs);
}

export function createReadStateEntry(input: {
  path: string;
  mtimeMs: number;
  sizeBytes: number;
  isPartialView: boolean;
}): ReadFileStateEntry {
  return {
    path: input.path,
    mtimeMs: input.mtimeMs,
    sizeBytes: input.sizeBytes,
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
  current: { mtimeMs: number; sizeBytes: number },
): { ok: true } | { ok: false; message: string } {
  const entry = getReadState(map, path);
  if (!entry || entry.isPartialView) return { ok: false, message: FILE_NOT_READ_MESSAGE };
  if (isReadStateStale(entry, current)) return { ok: false, message: FILE_STALE_MESSAGE };
  return { ok: true };
}
