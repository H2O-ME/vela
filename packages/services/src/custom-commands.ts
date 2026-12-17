import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import {
  basename,
  dirname,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { createServiceLogger } from "./service-logger.js";

/**
 * 自定义命令发现（照 ZCode `adapters/commands/{index,roots}.ts` 的 Vela 子集）。
 *
 * 目录规则逐条对齐：
 * - 用户级 `~/.zcode/commands`、`~/.agents/commands`（`.zcode` 先扫，同名先到先赢）；
 * - workspace 祖先链（自身→`.git` 根）每层同样的两根；
 * - 命令名 = 相对路径去 `.md`、子目录以 `:` 连接（`sub/foo.md` → `sub:foo`）；
 * - frontmatter 只读宽松标量（description/argument-hint/disable-noninteractive/
 *   allowed-tools/model/skills），未知键只 warn 不拒绝；
 * - description 缺失时取正文首行非空文本，都没有则整条丢弃（ZCode 同门槛）。
 *
 * 与 ZCode 的差异（据实裁剪）：
 * - 无 config 禁用名单（`commandOverrides` 没有对应设置面）；
 *   插件命令根经 `extraCommandRoots` 注入（Host 插件服务的启用投影），
 *   排在全部用户/工作区根之后，同名先到先赢——插件命令不覆盖用户命令。
 * - 不实现 `loadCommand` 的 100KB 截断读取：展开时按同一上限兜底即可，
 *   正文超限在 `expandCustomCommandPrompt` 里截断并标注。
 *
 * 安全边界：只扫 `.zcode/commands` 与 `.agents/commands` 两类根，
 * 不跟随悬空 symlink（stat 失败跳过，ZCode 同语义），文件按 UTF-8 文本读，
 * 不执行其中任何 shell 块（`!` 块改写成交给模型的 Bash 指令，与 ZCode 同分工）。
 */

export interface CustomCommandMetadata {
  name: string;
  description: string;
  argumentHint?: string;
  disableNonInteractive: boolean;
  allowedTools: string[];
  skills: string[];
  model?: string;
  path: string;
  scope: "user" | "project" | "plugin";
  source: "zcode" | "agents" | "plugin";
  /** 插件命令所属插件 id（`<name>@<marketplace>`），仅 plugin 根填充。 */
  pluginId?: string;
}

export interface CustomCommandContent extends CustomCommandMetadata {
  content: string;
  truncated: boolean;
}

export interface ListCustomCommandsOptions {
  workingDirectory: string;
  homeDirectory?: string;
  /**
   * 插件命令根（启用插件的 `commands/` 目录 + 所属插件 id），由插件服务投影注入。
   * 排在全部内置根之后；pluginId 用于展开时的来源标注与冲突诊断。
   */
  extraCommandRoots?: Array<{ path: string; pluginId: string }>;
}

const COMMAND_EXTENSION = ".md";
const COMMAND_NAME_PATTERN = /^[a-z0-9][a-z0-9_:-]{0,63}$/;
const MAX_SCAN_DEPTH = 12;
const MAX_DESCRIPTION_LENGTH = 1024;
const MAX_COMMAND_BYTES = 100_000;
const SAFE_FRONTMATTER_KEYS = new Set([
  "allowed-tools",
  "argument-hint",
  "description",
  "disable-noninteractive",
  "model",
  "skills",
]);

interface CommandRoot {
  path: string;
  scope: CustomCommandMetadata["scope"];
  source: CustomCommandMetadata["source"];
  priority: number;
  pluginId?: string;
}

/** 发现全部自定义命令（同名先到先赢；结果按名排序，ZCode 同序）。 */
export async function listCustomCommands(
  options: ListCustomCommandsOptions,
): Promise<CustomCommandMetadata[]> {
  const logger = createServiceLogger("vela-commands");
  const roots = await resolveCommandRoots(options);
  const selected = new Map<string, CustomCommandMetadata>();

  for (const root of roots) {
    const files = await scanMarkdownFiles(root.path);
    for (const path of files) {
      const parsed = await parseCommandFile(path, root, logger);
      if (!parsed) continue;
      if (selected.has(parsed.name)) {
        logger.warn("duplicate custom command ignored", {
          name: parsed.name,
          path,
        });
        continue;
      }
      selected.set(parsed.name, parsed);
    }
  }
  return [...selected.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** 按名加载一条命令正文（展开用）；不存在抛 `custom-command.not-found` 供调用方降级为普通 prompt。 */
export async function loadCustomCommand(input: {
  workingDirectory: string;
  homeDirectory?: string;
  name: string;
}): Promise<CustomCommandContent> {
  const commands = await listCustomCommands(input);
  const normalized = normalizeCommandName(input.name);
  const metadata = commands.find((command) => command.name === normalized);
  if (!metadata) throw new Error("custom-command.not-found");
  const raw = await readFile(metadata.path, "utf8");
  const truncated = Buffer.byteLength(raw, "utf8") > MAX_COMMAND_BYTES;
  const body = stripFrontmatter(raw).trim();
  return {
    ...metadata,
    content: truncated ? body.slice(0, MAX_COMMAND_BYTES) : body,
    truncated,
  };
}

// ── 根解析（照 ZCode roots.ts：user 在前、workspace 祖先链在后、.zcode 先） ──

async function resolveCommandRoots(
  options: ListCustomCommandsOptions,
): Promise<CommandRoot[]> {
  const home = options.homeDirectory ?? homedir();
  const workingDirectory = resolve(options.workingDirectory);
  const roots: CommandRoot[] = [];
  let priority = 0;
  const nextPriority = () => {
    priority += 10;
    return priority;
  };

  roots.push(...commandRootsForBase(home, "user", nextPriority));
  const directories = await resolveProjectDirectories(workingDirectory);
  for (const directory of directories) {
    roots.push(...commandRootsForBase(directory, "project", nextPriority));
  }
  // 插件根排最后：同名用户/工作区命令先到先赢（与技能发现同序）。
  for (const extra of options.extraCommandRoots ?? []) {
    roots.push({
      path: extra.path,
      scope: "plugin",
      source: "plugin",
      priority: nextPriority(),
      pluginId: extra.pluginId,
    });
  }
  return roots;
}

function commandRootsForBase(
  base: string,
  scope: CommandRoot["scope"],
  nextPriority: () => number,
): CommandRoot[] {
  return [
    { path: join(base, ".zcode", "commands"), scope, source: "zcode", priority: nextPriority() },
    { path: join(base, ".agents", "commands"), scope, source: "agents", priority: nextPriority() },
  ];
}

async function resolveProjectDirectories(
  workingDirectory: string,
): Promise<string[]> {
  const worktreeRoot = await findWorktreeRoot(workingDirectory);
  if (!worktreeRoot) return [workingDirectory];
  const directories: string[] = [];
  let current = workingDirectory;
  while (true) {
    directories.push(current);
    if (current === worktreeRoot || current === dirname(current)) break;
    current = dirname(current);
  }
  return directories;
}

async function findWorktreeRoot(
  workingDirectory: string,
): Promise<string | null> {
  let current = workingDirectory;
  while (true) {
    try {
      await stat(join(current, ".git"));
      return current;
    } catch {
      const parent = dirname(current);
      if (parent === current) return null;
      current = parent;
    }
  }
}

// ── 扫描与解析（逐条照 ZCode adapters/commands/index.ts） ──

async function scanMarkdownFiles(
  directory: string,
  depth = 0,
): Promise<string[]> {
  if (depth > MAX_SCAN_DEPTH) return [];
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return [];
  }
  const results: string[] = [];
  for (const entry of entries) {
    const path = resolve(directory, entry.name);
    let isDirectory = entry.isDirectory();
    let isFile = entry.isFile();
    if (entry.isSymbolicLink()) {
      try {
        const target = await stat(path);
        isDirectory = target.isDirectory();
        isFile = target.isFile();
      } catch {
        continue;
      }
    }
    if (isDirectory) {
      results.push(...(await scanMarkdownFiles(path, depth + 1)));
    } else if (isFile && entry.name.toLowerCase().endsWith(COMMAND_EXTENSION)) {
      results.push(path);
    }
  }
  return results;
}

async function parseCommandFile(
  path: string,
  root: CommandRoot,
  logger: ReturnType<typeof createServiceLogger>,
): Promise<CustomCommandMetadata | null> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    return null;
  }
  const name = commandNameFromPath(path, root.path);
  if (!COMMAND_NAME_PATTERN.test(name)) {
    logger.warn("invalid custom command name", { name, path });
    return null;
  }
  const parsed = parseFlatFrontmatter(extractFrontmatter(raw));
  const body = stripFrontmatter(raw).trim();
  const description =
    parseScalar(parsed.values.description) ?? extractDescription(body);
  if (!description) {
    logger.warn("custom command missing description", { name, path });
    return null;
  }
  for (const key of parsed.keys) {
    if (SAFE_FRONTMATTER_KEYS.has(key)) continue;
    logger.warn("unknown custom command frontmatter key", { key, name, path });
  }
  return {
    name,
    description: truncate(description, MAX_DESCRIPTION_LENGTH),
    argumentHint: parseScalar(parsed.values["argument-hint"]),
    disableNonInteractive: parseBoolean(parsed.values["disable-noninteractive"]),
    allowedTools: parseList(parsed.values["allowed-tools"]),
    skills: parseList(parsed.values.skills),
    model: parseScalar(parsed.values.model),
    path,
    scope: root.scope,
    source: root.source,
    ...(root.pluginId ? { pluginId: root.pluginId } : {}),
  };
}

function commandNameFromPath(path: string, rootPath: string): string {
  const withoutExtension = relative(rootPath, path).slice(
    0,
    -COMMAND_EXTENSION.length,
  );
  return normalizeCommandName(
    withoutExtension.split(/[\\/]+/).join(":"),
  );
}

export function normalizeCommandName(name: string): string {
  return name.trim().replace(/^\/+/, "").toLowerCase();
}

// ── frontmatter（与 skills/frontmatter.ts 同一宽松读法，不引入 yaml 库） ──

const FENCE = "---";

function extractFrontmatter(content: string): string | null {
  const normalized = content.replace(/^\uFEFF/, "");
  if (!normalized.startsWith(FENCE)) return null;
  const lines = normalized.split(/\r?\n/);
  if (lines[0]?.trim() !== FENCE) return null;
  const endIndex = lines.findIndex(
    (line, index) => index > 0 && line.trim() === FENCE,
  );
  if (endIndex <= 0) return null;
  return lines.slice(1, endIndex).join("\n");
}

function stripFrontmatter(content: string): string {
  const normalized = content.replace(/^\uFEFF/, "");
  if (!normalized.startsWith(FENCE)) return content;
  const lines = normalized.split(/\r?\n/);
  const endIndex = lines.findIndex(
    (line, index) => index > 0 && line.trim() === FENCE,
  );
  if (endIndex <= 0) return content;
  return lines.slice(endIndex + 1).join("\n");
}

function parseFlatFrontmatter(frontmatter: string | null): {
  keys: string[];
  values: Record<string, string>;
} {
  const values: Record<string, string> = {};
  const keys: string[] = [];
  if (!frontmatter) return { keys, values };
  for (const line of frontmatter.split(/\r?\n/)) {
    if (line.trim().length === 0 || line.trim().startsWith("#")) continue;
    if (/^\s/.test(line)) continue;
    const separator = line.indexOf(":");
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    keys.push(key);
    values[key] = line.slice(separator + 1).trim();
  }
  return { keys, values };
}

function parseScalar(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed || undefined;
}

function parseBoolean(value: string | undefined): boolean {
  const scalar = parseScalar(value)?.toLowerCase();
  return scalar === "true" || scalar === "yes";
}

function parseList(value: string | undefined): string[] {
  const scalar = parseScalar(value);
  if (!scalar) return [];
  const withoutBrackets = scalar.replace(/^\[/, "").replace(/\]$/, "");
  return withoutBrackets
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function extractDescription(body: string): string | undefined {
  const line = body
    .split(/\r?\n/)
    .map((candidate) =>
      candidate.replace(/^#+\s*/, "").replace(/^[-*]\s*/, "").trim(),
    )
    .find(Boolean);
  return line ? truncate(line, MAX_DESCRIPTION_LENGTH) : undefined;
}

function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? value.slice(0, maxLength) : value;
}
