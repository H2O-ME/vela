import { readFile, stat } from "node:fs/promises";
import { normalize } from "node:path";
import type { AgentTool } from "../tool.js";
import { resolveInsideWorkspace, toDisplayPath } from "./path.js";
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
    const matches = await globWorkspace({
      rootPath: context.rootPath,
      baseDir,
      pattern,
      limit: MAX_GLOB_RESULTS,
    });
    return { text: matches.length > 0 ? matches.join("\n") : "(no matches)" };
  },
};

export const searchFilesTool: AgentTool = {
  name: "Grep",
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

    const absoluteBase = resolveInsideWorkspace({
      rootPath: context.rootPath,
      inputPath: baseDir,
    });
    const baseStats = await stat(absoluteBase).catch(() => null);
    if (baseStats === null) {
      return errorResult("Path does not exist: " + baseDir);
    }

    const files = await collectSearchFiles({
      rootPath: context.rootPath,
      absoluteBase,
      globPattern: globFilter,
    });

    const entries: string[] = [];
    for (const relative of files) {
      if (headLimit !== 0 && entries.length >= headLimit) break;
      const absolute = resolveInsideWorkspace({
        rootPath: context.rootPath,
        inputPath: relative,
      });
      const content = await readFile(absolute, "utf8").catch(() => null);
      if (content === null) continue;

      const lines = content.split("\n");
      let matchCount = 0;
      for (let index = 0; index < lines.length; index += 1) {
        if (headLimit !== 0 && entries.length >= headLimit) break;
        const line = lines[index] ?? "";
        if (!regex.test(line)) continue;
        matchCount += 1;
        if (mode !== "content") continue;

        const prefix = showLineNumbers
          ? relative + ":" + String(index + 1) + ":"
          : relative + ":";
        entries.push(prefix + " " + line.trim());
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
 * 收集搜索目标文件。
 *
 * `absoluteBase` 可以是目录或单个文件；`globPattern` 在相对 base 的路径上匹配。
 * 文件数上限独立于结果上限：没有任何上限的目录遍历会在 node_modules 这类
 * 大目录上把一次 Grep 变成几十万次 stat。
 */
async function collectSearchFiles(input: {
  rootPath: string;
  absoluteBase: string;
  globPattern: string | undefined;
}): Promise<string[]> {
  const stats = await stat(input.absoluteBase).catch(() => null);
  if (stats === null) return [];
  if (stats.isFile())
    return [toDisplayPath(input.rootPath, input.absoluteBase)];

  return globWorkspace({
    rootPath: input.rootPath,
    baseDir: input.absoluteBase,
    pattern: input.globPattern ?? "**/*",
    limit: MAX_GREP_FILES,
  });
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
}): Promise<string[]> {
  const { readdir } = await import("node:fs/promises");
  const matcher = compileGlob(input.pattern);
  const absoluteBase = resolveInsideWorkspace({
    rootPath: input.rootPath,
    inputPath: input.baseDir,
  });
  const results: string[] = [];

  async function walk(absoluteDir: string): Promise<void> {
    if (results.length >= input.limit) return;
    const entries = await readdir(absoluteDir, { withFileTypes: true }).catch(
      () => null,
    );
    if (entries === null) return;

    for (const entry of entries) {
      if (results.length >= input.limit) return;
      if (entry.name === "node_modules" || entry.name === ".git") continue;

      const absolutePath = normalize(absoluteDir + "/" + entry.name);
      if (entry.isDirectory()) {
        await walk(absolutePath);
        continue;
      }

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
