import { mkdir, readFile, readdir, realpath, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname } from "node:path";
import { isUtf8 } from "node:buffer";
import { MAX_TEXT_BYTES, readTextLines } from "./text-lines.js";
import type { AgentTool } from "../tool.js";
import { resolveReadablePath, resolveWritablePath, toDisplayPath } from "./path.js";
import {
  errorResult,
  optionalInteger,
  parseArgs,
  requireString,
} from "./input.js";
import { listFilesTool, searchFilesTool } from "./search.js";
import { levenshteinDistance } from "./levenshtein.js";
import {
  checkFileFreshness,
  createReadStateEntry,
  setReadState,
} from "../read-state.js";

/**
 * 文件读写工具：Read / Write / Edit。
 *
 * 命名与输入字段**逐字对齐 ZCode**（`tool/handlers/*.ts` 与
 * `contracts/src/tools/*.ts`）：
 *
 * - 工具名首字母大写：`Read` / `Write` / `Edit`。
 *   曾经写成小写，模型对这套名字的训练分布与 ZCode 不一致，
 *   UI 上也无法与 ZCode 的工具行一一对应。
 * - Read：`file_path` / `offset` / `limit`，offset 是**行号**（1 起），
 *   输出 `行号\t内容`，截断时附分页提示。
 * - Write/Edit 受 `read-state` 约束：已存在的文件必须先完整 Read。
 *
 * 搜索类工具（Glob/Grep）在 `search.ts`，共用同一套入参辅助。
 */

const DEFAULT_READ_LINES = 2_000;

export const readFileTool: AgentTool = {
  name: "Read",
  requiresReadPath: true,
  description:
    "Read a file. Returns numbered lines. Use offset/limit for large files.",
  sideEffect: "read",
  concurrentSafe: true,
  needsApproval: false,
  inputSchema: {
    type: "object",
    properties: {
      file_path: {
        type: "string",
        description:
          "Path to the file, absolute or relative to the workspace root",
      },
      offset: {
        type: "integer",
        minimum: 0,
        description:
          "The line number to start reading from. Only provide if the file is too large to read at once.",
      },
      limit: {
        type: "integer",
        minimum: 1,
        description:
          "The number of lines to read. Only provide if the file is too large to read at once.",
      },
    },
    required: ["file_path"],
    additionalProperties: false,
  },
  async invoke(args, context) {
    const input = parseArgs(args);
    const { path: absolute, workspace, external } = await resolveReadablePath(
      context, requireString(input, "file_path"), "file",
    );

    let stats;
    try {
      stats = await stat(absolute);
    } catch (error) {
      // 修复依据：ZCode `createMissingReadFileMessage` + `findSimilarFilename`：
      // 路径拼错时只给裸 ENOENT，模型往往要浪费一两轮猜对路径。这里补上
      // 工作目录提示与相近文件名（先同 stem 再 Levenshtein ≤ 3），与 Skill
      // 工具的未知名建议共用 levenshteinDistance，避免阈值漂移。
      if (isNotFound(error)) {
        // A grant for one external file does not include a listing of its siblings.
        if (external) return errorResult("File does not exist.");
        return errorResult(await createMissingReadFileMessage(absolute, context.rootPath));
      }
      throw error;
    }
    if (stats.isDirectory()) {
      return errorResult("Path is a directory, not a file");
    }
    if (!stats.isFile()) return errorResult("Read requires a regular file.");

    const requestedOffset = optionalInteger(input, "offset") ?? 0;
    const limit = optionalInteger(input, "limit") ?? DEFAULT_READ_LINES;
    if (limit < 1) return errorResult("limit must be at least 1");
    if (stats.size > MAX_TEXT_BYTES) {
      if (input.offset === undefined && input.limit === undefined) {
        return errorResult("File content exceeds the maximum allowed size. Use offset and limit to read specific portions.");
      }
      const first = Math.max(1, requestedOffset);
      const page: string[] = [];
      let lineNumber = 0;
      let used = 0;
      for await (const line of readTextLines(absolute, context.signal)) {
        if (++lineNumber < first) continue;
        const size = Buffer.byteLength(line) + 1;
        if (page.length >= limit || (page.length > 0 && used + size > MAX_TEXT_BYTES)) {
          page.unshift(`[Truncated: Call Read with offset=${lineNumber} limit=${limit} for the next page.]`);
          break;
        }
        page.push(String(lineNumber) + "\t" + line);
        used += size;
      }
      setReadState(context.readFileState, createReadStateEntry({
        path: absolute, mtimeMs: stats.mtimeMs, sizeBytes: stats.size, isPartialView: true,
      }));
      return { text: page.join("\n") };
    }

    const bytes = await readFile(absolute);
    if (bytes.includes(0) || !isUtf8(bytes)) {
      return errorResult("Read supports UTF-8 text files. This file appears to be binary or uses another encoding.");
    }
    const raw = bytes.toString("utf8");
    const lines = raw.split("\n");
    // ZCode 的 offset 是行号（1 起），0 与 1 都表示从头读。
    // 曾经按 0 起解释，导致截断提示里的 "offset=下一页行号" 会多读一行。
    const startLine = requestedOffset <= 1 ? 1 : requestedOffset;
    const slice = lines.slice(startLine - 1, startLine - 1 + limit);

    if (raw.length === 0) {
      setReadState(
        context.readFileState,
        createReadStateEntry({
          path: absolute,
          mtimeMs: stats.mtimeMs,
          sizeBytes: stats.size,
          isPartialView: false,
        }),
      );
      return {
        text: "<system-reminder>Warning: the file exists but the contents are empty.</system-reminder>",
      };
    }

    // 行号格式照 ZCode `addReadLineNumbers`：`${lineNumber}\t${line}`。
    const numbered = slice
      .map((line, index) => String(startLine + index) + "\t" + line)
      .join("\n");

    const lastShown = startLine + slice.length - 1;
    const banner =
      lastShown < lines.length
        ? formatTruncationBanner({
            display: toDisplayPath(workspace, absolute),
            startLine,
            lastShown,
            totalLines: lines.length,
            nextLimit: slice.length,
          })
        : "";

    // 记录已读状态：Write/Edit 依赖它判断"是否读过、是否过期"。
    // 只读了部分视图时标记 isPartialView —— 部分视图不足以支撑安全的整文件替换。
    setReadState(
      context.readFileState,
      createReadStateEntry({
        path: absolute,
        mtimeMs: stats.mtimeMs,
        sizeBytes: stats.size,
        isPartialView: startLine > 1 || slice.length < lines.length,
      }),
    );

    return { text: [banner, numbered].filter(Boolean).join("\n\n") };
  },
};

export const writeFileTool: AgentTool = {
  name: "Write",
  description:
    "Create or overwrite a file in the workspace with the given content.",
  sideEffect: "write",
  needsApproval: true,
  inputSchema: {
    type: "object",
    properties: {
      file_path: {
        type: "string",
        description:
          "Path to the file, absolute or relative to the workspace root",
      },
      content: { type: "string", description: "Full content to write" },
    },
    required: ["file_path", "content"],
    additionalProperties: false,
  },
  async invoke(args, context) {
    const input = parseArgs(args);
    const absolute = await resolveWritablePath(context.rootPath, requireString(input, "file_path"));
    const content = requireString(input, "content", true);

    const existing = await stat(absolute).catch((error: unknown) => {
      if (isNotFound(error)) return null;
      throw error;
    });
    // 覆盖写入要先留一份旧内容，否则这一轮无法撤销。读不出来（二进制/权限）
    // 时不伪造 checkpoint：把"未知旧内容"当成 null 会让撤销误删已有文件。
    let before: string | null = null;
    if (existing !== null) {
      // 已存在的文件必须先完整读过：否则模型可能用几分钟前的认知覆盖
      // 用户或 linter 刚刚做过的修改（ZCode 同款 read-before-write 约束）。
      const freshness = checkFileFreshness(context.readFileState, absolute, {
        mtimeMs: existing.mtimeMs,
        sizeBytes: existing.size,
      });
      if (!freshness.ok) return errorResult(freshness.message);
      before = await readFile(absolute, "utf8");
    }

    // 新建文件允许带目录：模型经常直接写 `src/foo/bar.ts`，
    // 父目录不存在时失败会迫使其额外调用一次 shell（ZCode Write 同样自动建目录）。
    if (existing === null) await mkdir(dirname(absolute), { recursive: true });
    context.signal.throwIfAborted();
    await writeFile(absolute, content, { encoding: "utf8", flag: existing ? "w" : "wx" });
    const written = await stat(absolute);
    setReadState(
      context.readFileState,
      createReadStateEntry({
        path: absolute,
        mtimeMs: written.mtimeMs,
        sizeBytes: written.size,
        isPartialView: false,
      }),
    );

    const display = toDisplayPath(await realpath(context.rootPath), absolute);
    context.recordFileChange?.({ relativePath: display, before, after: content });
    const bytes = Buffer.byteLength(content, "utf8");
    return {
      text: JSON.stringify({
        filePath: display,
        changeType: existing !== null ? "update" : "create",
        bytes,
      }),
    };
  },
};

export const editFileTool: AgentTool = {
  name: "Edit",
  description:
    "Replace an exact string in a file. old_string must match exactly and uniquely unless replace_all is set.",
  sideEffect: "write",
  needsApproval: true,
  inputSchema: {
    type: "object",
    properties: {
      file_path: { type: "string", description: "Path to the file to modify" },
      old_string: { type: "string", description: "Exact text to replace" },
      new_string: { type: "string", description: "Replacement text" },
      replace_all: {
        type: "boolean",
        description:
          "Replace every occurrence instead of requiring a unique match",
      },
    },
    required: ["file_path", "old_string", "new_string"],
    additionalProperties: false,
  },
  async invoke(args, context) {
    const input = parseArgs(args);
    const absolute = await resolveWritablePath(context.rootPath, requireString(input, "file_path"));
    const oldString = requireString(input, "old_string", true);
    const newString = requireString(input, "new_string", true);
    const replaceAll = input.replace_all === true;

    // 修复依据：ZCode `edit.ts` 在任何 stat/读文件前判 `old_string === new_string`
    // 并返回 `EditErrorCode.NO_CHANGE`。此前 Vela 仍写一遍文件（mtime 前进）、
    // 更新 read-state 并记 checkpoint，轮尾文件变更卡出现"改了 1 行"的幽灵记录，
    // 撤销还会"还原"成相同内容。短路在最前面，连审批都不该为无变更触发。
    // 判定前先归一换行：CRLF 文件里 old="a\nb"、new="a\r\nb" 实际无变更。
    if (normalizeLineEndings(oldString) === normalizeLineEndings(newString)) {
      return errorResult(
        "No changes to make: old_string and new_string are exactly the same.",
      );
    }

    const stats = await stat(absolute);
    const freshness = checkFileFreshness(context.readFileState, absolute, {
      mtimeMs: stats.mtimeMs,
      sizeBytes: stats.size,
    });
    if (!freshness.ok) return errorResult(freshness.message);

    const original = await readFile(absolute, "utf8");
    // 照 ZCode `edit-matchers.ts` 的 normalizeLineEndings + `detectLineEndings`：
    // 匹配一律在 LF 空间做，写回时再还原原文件的换行风格。少了这一步，
    // Windows 上 CRLF 文件里模型传 `\n` 组成的 old_string 永远匹配不到
    // （occurrences === 0 → 误导性的 "not found"），而 old="a\nb"、
    // new="a\r\nb" 这种"只改换行"的入参还会被误判成有变更。
    const lineEnding = detectLineEndings(original);
    const normalizedOriginal = normalizeLineEndings(original);
    const normalizedOld = normalizeLineEndings(oldString);
    const normalizedNew = normalizeLineEndings(newString);
    const occurrences = countOccurrences(normalizedOriginal, normalizedOld);

    if (occurrences === 0) {
      // 明确区分"找不到"与"不唯一"：两种失败对模型的下一步动作完全不同。
      return errorResult("old_string was not found in the file");
    }
    if (occurrences > 1 && !replaceAll) {
      return errorResult(
        "old_string matched multiple locations; provide a longer unique string or set replace_all",
      );
    }

    const replaced = replaceAll
      ? normalizedOriginal.split(normalizedOld).join(normalizedNew)
      : normalizedOriginal.replace(normalizedOld, () => normalizedNew);
    const updated =
      lineEnding === "CRLF" ? replaced.replaceAll("\n", "\r\n") : replaced;
    context.signal.throwIfAborted();
    await writeFile(absolute, updated, "utf8");
    const written = await stat(absolute);
    setReadState(
      context.readFileState,
      createReadStateEntry({
        path: absolute,
        mtimeMs: written.mtimeMs,
        sizeBytes: written.size,
        isPartialView: false,
      }),
    );

    const display = toDisplayPath(await realpath(context.rootPath), absolute);
    context.recordFileChange?.({
      relativePath: display,
      before: original,
      after: updated,
    });

    return {
      text: JSON.stringify({
        filePath: display,
        replacements: replaceAll ? occurrences : 1,
      }),
    };
  },
};

/**
 * 换行归一（照 ZCode `edit-matchers.ts` 的 `normalizeLineEndings`）。
 * Edit 的匹配与 NO_CHANGE 判定都必须在 LF 空间进行，否则 CRLF 文件
 * 与模型输出的 `\n` 永远对不上。
 */
function normalizeLineEndings(content: string): string {
  return content.replaceAll("\r\n", "\n");
}

/** 照 ZCode `edit.ts` 的 `detectLineEndings`：CRLF 多于裸 LF 即视为 CRLF 文件。 */
function detectLineEndings(content: string): "LF" | "CRLF" {
  let crlfCount = 0;
  let lfCount = 0;
  for (let index = 0; index < content.length; index += 1) {
    if (content[index] !== "\n") continue;
    if (index > 0 && content[index - 1] === "\r") crlfCount += 1;
    else lfCount += 1;
  }
  return crlfCount > lfCount ? "CRLF" : "LF";
}

function countOccurrences(haystack: string, needle: string): number {
  if (needle.length === 0) return 0;
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    count += 1;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}

/** 截断提示照 ZCode `read-text.ts` 的分页措辞：模型据此能直接发起下一页读取。 */
function formatTruncationBanner(input: {
  display: string;
  startLine: number;
  lastShown: number;
  totalLines: number;
  nextLimit: number;
}): string {
  return [
    "[Truncated: PARTIAL view — " + input.display + ": showing lines ",
    String(input.startLine),
    "-",
    String(input.lastShown),
    " of ",
    String(input.totalLines),
    " total. Call Read with offset=",
    String(input.lastShown + 1),
    " limit=",
    String(input.nextLimit),
    " for the next page.]",
  ].join("");
}

function isNotFound(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}

/** 照 ZCode `createMissingReadFileMessage`：cwd 提示 + 可选相近文件名建议。 */
async function createMissingReadFileMessage(
  absolute: string,
  rootPath: string,
): Promise<string> {
  const suggestion = await findSimilarFilename(absolute);
  return [
    `File does not exist. Note: your current working directory is ${rootPath}.`,
    suggestion ? ` Did you mean ${suggestion}?` : "",
  ].join("");
}

/** 照 ZCode `findSimilarFilename`：列同目录文件，先同 stem 再 Levenshtein ≤ 3。 */
async function findSimilarFilename(absolute: string): Promise<string | undefined> {
  try {
    const parent = dirname(absolute);
    const targetName = basename(absolute);
    const targetStem = basename(absolute, extname(absolute));
    const entries = (await readdir(parent, { withFileTypes: true }))
      .filter((entry) => entry.isFile() || entry.isSymbolicLink())
      .map((entry) => entry.name)
      .filter((name) => name !== targetName)
      .sort();
    const sameStem = entries.find(
      (name) => basename(name, extname(name)) === targetStem,
    );
    if (sameStem) return sameStem;
    return entries.find((name) => levenshteinDistance(name, targetName) <= 3);
  } catch {
    return undefined;
  }
}

export const builtinTools: AgentTool[] = [
  readFileTool,
  writeFileTool,
  editFileTool,
  listFilesTool,
  searchFilesTool,
];
