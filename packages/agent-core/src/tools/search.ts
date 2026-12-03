import { readdir, stat } from "node:fs/promises";
import { MAX_TEXT_BYTES, readTextLines } from "./text-lines.js";
import { join, resolve } from "node:path";
import type { AgentTool } from "../tool.js";
import { resolveReadablePath, resolveSearchChild, toDisplayPath } from "./path.js";
import {
  describeError,
  errorResult,
  parseArgs,
  requireString,
} from "./input.js";

/**
 * 搜索类工具：Glob / Grep。
 *
 * 与 `files.ts`（Read/Write/Edit）分开的原因：
 * - 两者共享同一套目录遍历与 glob 编译，但文件读写不需要这些；
 * - 一个文件超过 600 行后被架构检查拦住，而按职责拆分比压缩注释更好。
 *
 * 输入字段逐字对齐 ZCode（`contracts/src/tools/glob.ts` / `grep.ts`）。
 * 未实现的 Grep 字段（`-A/-B/-C/context/-o/type/multiline/offset`）明确不支持：
 * schema 是 `additionalProperties: false`，多传会被拒绝，而不是静默忽略。
 */

const MAX_GLOB_RESULTS = 200;
const DEFAULT_GREP_HEAD_LIMIT = 250;
const MAX_GREP_FILES = 2_000;

export const listFilesTool: AgentTool = {
  name: "Glob",
  requiresReadPath: true,
  description:
    "Find files in the workspace by glob pattern, such as src/**/*.ts.",
  sideEffect: "read",
  concurrentSafe: true,
  needsApproval: false,
  inputSchema: {
    type: "object",
    properties: {
      pattern: {
        type: "string",
        description: "The glob pattern to match files against",
      },
      path: {
        type: "string",
        description:
          "The directory to search in. If not specified, the workspace root is used. Omit this field for the default.",
      },
    },
    required: ["pattern"],
    additionalProperties: false,
  },
  async invoke(args, context) {
    const input = parseArgs(args);
    const pattern = requireString(input, "pattern");
    const baseDir =
      typeof input.path === "string" && input.path.trim().length > 0
        ? input.path
        : ".";
    const { path, workspace } = await resolveReadablePath(context, baseDir, "directory");
    const matches = await globWorkspace({
      rootPath: workspace,
      baseDir: path,
      signal: context.signal,
      pattern,
      limit: MAX_GLOB_RESULTS,
    });
    return { text: matches.length > 0 ? matches.join("\n") : "(no matches)" };
  },
};

export const searchFilesTool: AgentTool = {
  name: "Grep",
  requiresReadPath: true,
  description:
    "Search file contents in the workspace using a regular expression. Defaults to listing matching files.",
  sideEffect: "read",
  concurrentSafe: true,
  needsApproval: false,
  inputSchema: {
    type: "object",
    properties: {
      pattern: {
        type: "string",
        description:
          "The regular expression pattern to search for in file contents",
      },
      path: {
        type: "string",
        description:
          "File or directory to search in. Defaults to the workspace root.",
      },
      glob: {
        type: "string",
        description:
          'Glob pattern to filter files (e.g. "*.js", "*.{ts,tsx}").',
      },
      output_mode: {
        type: "string",
        enum: ["content", "files_with_matches", "count"],
        description:
          'Output mode: "content" shows matching lines, "files_with_matches" shows file paths, "count" shows match counts. Defaults to "files_with_matches".',
      },
      "-n": {
        type: "boolean",
        description:
          'Show line numbers in output (rg -n). Requires output_mode: "content". Defaults to true.',
      },
      "-i": { type: "boolean", description: "Case insensitive search (rg -i)" },
      head_limit: {
        type: "integer",
        minimum: 0,
        description:
          "Limit output to first N lines/entries. Defaults to 250. Pass 0 for unlimited.",
      },
    },
    required: ["pattern"],
    additionalProperties: false,
  },
  async invoke(args, context) {
    const input = parseArgs(args);
    const source = requireString(input, "pattern");
    const mode = readGrepOutputMode(input.output_mode);
    const headLimit = readHeadLimit(input.head_limit);
    const showLineNumbers = input["-n"] !== false;
    const caseInsensitive = input["-i"] === true;

    let regex: RegExp;
    try {
      regex = new RegExp(source, caseInsensitive ? "i" : "");
    } catch (error) {
      return errorResult("Invalid regular expression: " + describeError(error));
    }

    const baseDir =
      typeof input.path === "string" && input.path.trim().length > 0
        ? input.path
        : ".";
    const globFilter =
      typeof input.glob === "string" && input.glob.trim().length > 0
        ? input.glob
        : undefined;

    const { path: absoluteBase, workspace, scope } = await resolveReadablePath(context, baseDir, "either");
    const baseStats = await stat(absoluteBase).catch(() => null);
    if (baseStats === null) {
      return errorResult("Path does not exist: " + baseDir);
    }
    if (!baseStats.isDirectory() && !baseStats.isFile()) return errorResult("Grep requires a file or directory.");

    if (scope && baseStats.isDirectory() !== (scope.kind === "directory")) {
      return errorResult("Search target changed during approval");
    }
    const files = baseStats.isDirectory()
      ? await globWorkspace({
          rootPath: workspace,
          baseDir: absoluteBase,
          pattern: globFilter ?? "**/*",
          limit: MAX_GREP_FILES,
          signal: context.signal,
        })
      : [toDisplayPath(workspace, absoluteBase)];

    const entries: string[] = [];
    let outputBytes = 0;
    for (const relative of files) {
      if (headLimit !== 0 && entries.length >= headLimit) break;
      context.signal.throwIfAborted();
      const absolute = await resolveSearchChild(absoluteBase, resolve(workspace, relative));
      if (absolute === null) continue;
      let matchCount = 0;
      let lineNumber = 0;
      try {
        for await (const line of readTextLines(absolute, context.signal)) {
          lineNumber++;
          if (!regex.test(line)) continue;
          matchCount++;
          if (mode === "files_with_matches") break;
          if (mode === "count") continue;
          const prefix = showLineNumbers ? relative + ":" + lineNumber + ":" : relative + ":";
          const entry = prefix + " " + line.trim();
          outputBytes += Buffer.byteLength(entry) + 1;
          if (outputBytes > MAX_TEXT_BYTES) {
            return { text: [...entries, "[Output truncated. Narrow the search or read the matching file by line.]"].join("\n") };
          }
          entries.push(entry);
          if (headLimit !== 0 && entries.length >= headLimit) break;
        }
      } catch (error) {
        context.signal.throwIfAborted();
        if (baseStats.isFile()) return errorResult(describeError(error));
        continue;
      }

      if (mode === "files_with_matches" && matchCount > 0)
        entries.push(relative);
      if (mode === "count" && matchCount > 0)
        entries.push(relative + ":" + String(matchCount));
    }

    return { text: entries.length > 0 ? entries.join("\n") : "(no matches)" };
  },
};

function readGrepOutputMode(
  value: unknown,
): "content" | "files_with_matches" | "count" {
  if (
    value === "content" ||
    value === "count" ||
    value === "files_with_matches"
  )
    return value;
  return "files_with_matches";
}

function readHeadLimit(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    return DEFAULT_GREP_HEAD_LIMIT;
  }
  return value;
}

/**
 * 极简 glob：把模式编译成正则后在目录树中匹配。
 *
 * 不引第三方 glob 库的原因：内置工具需要可预测的行为与零额外依赖，
 * 而模型实际用到的模式基本是 `**\/*.ts`、`src/**\/*` 这类形态。
 * 需要更复杂的能力（ignore 文件、符号链接策略）时再替换为成熟实现。
 */
async function globWorkspace(input: {
  rootPath: string;
  baseDir: string;
  pattern: string;
  limit: number;
  signal: AbortSignal;
}): Promise<string[]> {
  const matcher = compileGlob(input.pattern);
  const absoluteBase = input.baseDir;
  const results: string[] = [];

  async function walk(absoluteDir: string): Promise<void> {
    input.signal.throwIfAborted();
    if (results.length >= input.limit) return;
    const canonicalDir = await resolveSearchChild(absoluteBase, absoluteDir);
    if (canonicalDir === null) return;
    const entries = await readdir(canonicalDir, { withFileTypes: true }).catch(
      () => null,
    );
    if (entries === null) return;

    for (const entry of entries) {
      if (results.length >= input.limit) return;
      if (entry.name === "node_modules" || entry.name === ".git") continue;

      if (entry.isSymbolicLink()) continue;
      const absolutePath = join(canonicalDir, entry.name);
      if (entry.isDirectory()) {
        await walk(absolutePath);
        continue;
      }
      if (!entry.isFile()) continue;

      const relativeToBase = toDisplayPath(
        absoluteBase,
        absolutePath,
      ).replaceAll("\\", "/");
      if (!matcher.test(relativeToBase)) continue;
      results.push(toDisplayPath(input.rootPath, absolutePath));
    }
  }

  await walk(absoluteBase);
  return results;
}

function compileGlob(pattern: string): RegExp {
  const normalized = pattern.replaceAll("\\", "/").replace(/^\.\//, "");
  let source = "";
  let index = 0;

  while (index < normalized.length) {
    const char = normalized[index]!;
    if (char === "*") {
      if (normalized[index + 1] === "*") {
        // `**/` 匹配零或多级目录，`**` 单独出现匹配任意字符。
        if (normalized[index + 2] === "/") {
          source += "(?:.*/)?";
          index += 3;
          continue;
        }
        source += ".*";
        index += 2;
        continue;
      }
      source += "[^/]*";
      index += 1;
      continue;
    }
    if (char === "?") {
      source += "[^/]";
      index += 1;
      continue;
    }
    source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    index += 1;
  }

  return new RegExp("^" + source + "$");
}
