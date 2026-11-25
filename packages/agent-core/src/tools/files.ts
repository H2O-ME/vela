import { readFile, stat, writeFile } from "node:fs/promises";
import type { AgentTool, ToolContext, ToolResult } from "../tool.js";
import { resolveInsideWorkspace, toDisplayPath } from "./path.js";

/**
 * 内置工具：read / write / edit / glob / grep / bash。
 *
 * 输入字段名对齐 ZCode（`file_path`、`old_string`、`new_string`、`replace_all`、
 * `offset`、`limit`），因为模型对这套字段名有大量既有训练分布，
 * 改名只会降低工具调用成功率。
 */

const MAX_READ_BYTES = 256 * 1024;
const DEFAULT_READ_LINES = 2000;

export const readFileTool: AgentTool = {
  name: "read",
  description:
    "Read a file from the workspace. Returns numbered lines. Use offset/limit for large files.",
  sideEffect: "read",
  inputSchema: {
    type: "object",
    properties: {
      file_path: {
        type: "string",
        description: "Path to the file, absolute or relative to the workspace root",
      },
      offset: {
        type: "integer",
        minimum: 0,
        description: "Zero-based line offset to start reading from",
      },
      limit: {
        type: "integer",
        minimum: 1,
        description: "Maximum number of lines to read",
      },
    },
    required: ["file_path"],
    additionalProperties: false,
  },
  async invoke(args, context) {
    const input = parseArgs(args);
    const absolute = resolveInsideWorkspace({
      rootPath: context.rootPath,
      inputPath: requireString(input, "file_path"),
    });

    const stats = await stat(absolute);
    if (stats.isDirectory()) {
      return errorResult("Path is a directory, not a file");
    }
    if (stats.size > MAX_READ_BYTES) {
      return errorResult("File is too large to read in full; use offset and limit");
    }

    const raw = await readFile(absolute, "utf8");
    const lines = raw.split("\n");
    const offset = optionalInteger(input, "offset") ?? 0;
    const limit = optionalInteger(input, "limit") ?? DEFAULT_READ_LINES;
    const slice = lines.slice(offset, offset + limit);

    // 行号从 1 开始、按 offset 偏移：模型需要真实行号才能随后做精确编辑。
    const numbered = slice
      .map((line, index) => String(offset + index + 1).padStart(6, " ") + ": " + line)
      .join("\n");

    const display = toDisplayPath(context.rootPath, absolute);
    const header = lines.length > slice.length ? describeTruncation(lines.length, slice.length) : "";
    return { text: [display, header, numbered].filter(Boolean).join("\n") };
  },
};

export const writeFileTool: AgentTool = {
  name: "write",
  description: "Create or overwrite a file in the workspace with the given content.",
  sideEffect: "write",
  inputSchema: {
    type: "object",
    properties: {
      file_path: {
        type: "string",
        description: "Path to the file, absolute or relative to the workspace root",
      },
      content: { type: "string", description: "Full content to write" },
    },
    required: ["file_path", "content"],
    additionalProperties: false,
  },
  async invoke(args, context) {
    const input = parseArgs(args);
    const absolute = resolveInsideWorkspace({
      rootPath: context.rootPath,
      inputPath: requireString(input, "file_path"),
      allowCreate: true,
    });
    const content = requireString(input, "content", true);

    const existed = await stat(absolute).then(
      () => true,
      () => false,
    );
    await writeFile(absolute, content, "utf8");

    const display = toDisplayPath(context.rootPath, absolute);
    const bytes = Buffer.byteLength(content, "utf8");
    return {
      text: JSON.stringify({
        filePath: display,
        changeType: existed ? "update" : "create",
        bytes,
      }),
    };
  },
};

export const editFileTool: AgentTool = {
  name: "edit",
  description:
    "Replace an exact string in a file. old_string must match exactly and uniquely unless replace_all is set.",
  sideEffect: "write",
  inputSchema: {
    type: "object",
    properties: {
      file_path: { type: "string", description: "Path to the file to modify" },
      old_string: { type: "string", description: "Exact text to replace" },
      new_string: { type: "string", description: "Replacement text" },
      replace_all: {
        type: "boolean",
        description: "Replace every occurrence instead of requiring a unique match",
      },
    },
    required: ["file_path", "old_string", "new_string"],
    additionalProperties: false,
  },
  async invoke(args, context) {
    const input = parseArgs(args);
    const absolute = resolveInsideWorkspace({
      rootPath: context.rootPath,
      inputPath: requireString(input, "file_path"),
    });
    const oldString = requireString(input, "old_string", true);
    const newString = requireString(input, "new_string", true);
    const replaceAll = input.replace_all === true;

    const original = await readFile(absolute, "utf8");
    const occurrences = countOccurrences(original, oldString);

    if (occurrences === 0) {
      // 明确区分"找不到"与"不唯一"：两种失败对模型的下一步动作完全不同。
      return errorResult("old_string was not found in the file");
    }
    if (occurrences > 1 && !replaceAll) {
      return errorResult(
        "old_string matched multiple locations; provide a longer unique string or set replace_all",
      );
    }

    const updated = replaceAll
      ? original.split(oldString).join(newString)
      : original.replace(oldString, newString);
    await writeFile(absolute, updated, "utf8");

    return {
      text: JSON.stringify({
        filePath: toDisplayPath(context.rootPath, absolute),
        replacements: replaceAll ? occurrences : 1,
      }),
    };
  },
};

export const listFilesTool: AgentTool = {
  name: "glob",
  description: "List files in the workspace matching a glob pattern such as src/**/*.ts.",
  sideEffect: "read",
  inputSchema: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "Glob pattern relative to the workspace root" },
      max_results: { type: "integer", minimum: 1, description: "Maximum number of paths to return" },
    },
    required: ["pattern"],
    additionalProperties: false,
  },
  async invoke(args, context) {
    const input = parseArgs(args);
    const pattern = requireString(input, "pattern");
    const limit = optionalInteger(input, "max_results") ?? 200;
    const matches = await globWorkspace(context.rootPath, pattern, limit);
    return { text: matches.length > 0 ? matches.join("\n") : "(no matches)" };
  },
};

export const searchFilesTool: AgentTool = {
  name: "grep",
  description: "Search file contents in the workspace using a regular expression.",
  sideEffect: "read",
  inputSchema: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "Regular expression to search for" },
      include: { type: "string", description: "Optional glob limiting which files are searched" },
      max_results: { type: "integer", minimum: 1 },
    },
    required: ["pattern"],
    additionalProperties: false,
  },
  async invoke(args, context) {
    const input = parseArgs(args);
    const source = requireString(input, "pattern");
    const limit = optionalInteger(input, "max_results") ?? 100;

    let regex: RegExp;
    try {
      regex = new RegExp(source);
    } catch (error) {
      return errorResult("Invalid regular expression: " + describeError(error));
    }

    const include = typeof input.include === "string" ? input.include : "**/*";
    const files = await globWorkspace(context.rootPath, include, 2000);
    const hits: string[] = [];

    for (const relative of files) {
      if (hits.length >= limit) break;
      const absolute = resolveInsideWorkspace({ rootPath: context.rootPath, inputPath: relative });
      const content = await readFile(absolute, "utf8").catch(() => null);
      if (content === null) continue;

      const lines = content.split("\n");
      for (let index = 0; index < lines.length && hits.length < limit; index += 1) {
        const line = lines[index] ?? "";
        if (regex.test(line)) hits.push(relative + ":" + String(index + 1) + ": " + line.trim());
      }
    }

    return { text: hits.length > 0 ? hits.join("\n") : "(no matches)" };
  },
};

// ---------------------------------------------------------------------------
// 辅助
// ---------------------------------------------------------------------------

function parseArgs(args: unknown): Record<string, unknown> {
  if (typeof args !== "object" || args === null || Array.isArray(args)) {
    throw new Error("Tool arguments must be a JSON object");
  }
  return args as Record<string, unknown>;
}

function requireString(
  input: Record<string, unknown>,
  key: string,
  allowEmpty = false,
): string {
  const value = input[key];
  if (typeof value !== "string") throw new Error("Missing required string field: " + key);
  if (!allowEmpty && value.trim().length === 0) {
    throw new Error("Field must not be empty: " + key);
  }
  return value;
}

function optionalInteger(input: Record<string, unknown>, key: string): number | undefined {
  const value = input[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new Error("Field must be a non-negative integer: " + key);
  }
  return value;
}

function errorResult(message: string): ToolResult {
  return { text: message, isError: true };
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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

function describeTruncation(totalLines: number, returnedLines: number): string {
  return "(showing " + String(returnedLines) + " of " + String(totalLines) + " lines)";
}

/**
 * 极简 glob：把模式编译成正则后在目录树中匹配。
 *
 * 不引第三方 glob 库的原因：内置工具需要可预测的行为与零额外依赖，
 * 而模型实际用到的模式基本是 `**\/*.ts`、`src/**\/*` 这类形态。
 * 需要更复杂的能力（ignore 文件、符号链接策略）时再替换为成熟实现。
 */
async function globWorkspace(root: string, pattern: string, limit: number): Promise<string[]> {
  const { readdir } = await import("node:fs/promises");
  const matcher = compileGlob(pattern);
  const results: string[] = [];

  async function walk(relativeDir: string): Promise<void> {
    if (results.length >= limit) return;
    const absoluteDir = resolveInsideWorkspace({
      rootPath: root,
      inputPath: relativeDir === "" ? "." : relativeDir,
    });
    const entries = await readdir(absoluteDir, { withFileTypes: true }).catch(() => null);
    if (entries === null) return;

    for (const entry of entries) {
      if (results.length >= limit) return;
      if (entry.name === "node_modules" || entry.name === ".git") continue;

      const relativePath = relativeDir === "" ? entry.name : relativeDir + "/" + entry.name;
      if (entry.isDirectory()) {
        await walk(relativePath);
      } else if (matcher.test(relativePath)) {
        results.push(relativePath);
      }
    }
  }

  await walk("");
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

export const builtinTools: AgentTool[] = [
  readFileTool,
  writeFileTool,
  editFileTool,
  listFilesTool,
  searchFilesTool,
];
