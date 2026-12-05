import {
  BUILT_IN_AGENT_NAMES,
  agentColorSchema,
  agentPermissionModeSchema,
  createAgentStateId,
  type AgentColor,
  type AgentDiagnostic,
  type AgentPermissionMode,
  type AgentScope,
  type AgentSummary,
  type SubAgentConfig,
} from "./agent-types.js";

/**
 * 子智能体 Markdown（`<name>.md` + frontmatter）的解析与序列化。
 *
 * 逐条照 ZCode `packages/services/src/subagents/subagentMarkdown.ts` 移植。
 *
 * **与 ZCode 的唯一偏离：不引入 `yaml` 库。**
 * ZCode 先严格 YAML 解析、失败再回退到宽松读取；Vela 的 profile 字段全是
 * 标量或字符串数组，宽松读取已覆盖它们的全部常见写法（技能 frontmatter
 * 解析是同一取舍，见 `skills/frontmatter.ts` 文件头）。序列化侧对需要
 * 引号的标量（`*`、含 `: ` 的 pattern 等）显式加引号，保证写出的文件能被
 * 自己的解析器读回。
 *
 * 已照抄、容易"顺手改坏"的细节：
 * - **缺 frontmatter / 缺 name / 缺 description 是诊断，不是抛错**：
 *   一个坏文件不能让它旁边的文件也消失；
 * - **`description` 里的字面 `\n` 还原成换行**（历史文件常这么写）；
 * - **runtime 兼容的宽松读取优先于严格解析**：CLI 已加载的 profile 不能因为
 *   不是严格 YAML 而在设置页消失；
 * - **`tools` / `disallowedTools` 里的工具模式可能带括号**（`Bash(git:*)`），
 *   按顶层逗号/空白切分，括号内不切；
 * - **`readOnly` 只对内置为真**：workspace 作用域的 profile 必须可编辑。
 */

const VALID_COLORS = new Set<AgentColor>(agentColorSchema.options);
const VALID_PERMISSION_MODES = new Set<AgentPermissionMode>(
  agentPermissionModeSchema.options,
);

export interface ParseSubagentMarkdownInput {
  content: string;
  path: string;
  scope: AgentScope;
}

export interface ParseSubagentMarkdownResult {
  agent?: AgentSummary;
  diagnostic?: AgentDiagnostic;
}

/** 解析一份 agent Markdown（ZCode `parseSubagentMarkdown`）。 */
export function parseSubagentMarkdown(
  input: ParseSubagentMarkdownInput,
): ParseSubagentMarkdownResult {
  const parsed = splitMarkdownFrontmatter(input.content);
  if (parsed.frontmatter === undefined) {
    return {
      diagnostic: {
        code: "agent_missing_frontmatter",
        message: `Agent Markdown must include frontmatter: ${input.path}`,
        path: input.path,
      },
    };
  }

  const frontmatter = parseRuntimeCompatibleFrontmatter(parsed.frontmatter);

  const name = scalarString(frontmatter.name);
  const description = scalarString(frontmatter.description)?.replace(
    /\\n/gu,
    "\n",
  );
  if (!name) return missingRequiredDiagnostic("name", input.path);
  if (!description) return missingRequiredDiagnostic("description", input.path);

  const source = input.scope === "built-in" ? "built-in" : "user";
  const color = normalizeEnum(frontmatter.color, VALID_COLORS);
  const permissionMode = normalizeEnum(
    frontmatter.permissionMode,
    VALID_PERMISSION_MODES,
  );
  const maxTurns = normalizePositiveInteger(frontmatter.maxTurns);
  const tools = parseToolSpecList(frontmatter.tools);
  const disallowedTools = parseToolSpecList(frontmatter.disallowedTools);
  if (tools === null || disallowedTools === null) {
    const field = tools === null ? "tools" : "disallowedTools";
    return { diagnostic: {
      code: "agent_invalid_tool_rules",
      message: `Invalid ${field}. Use a tool name or a list of tool names: ${input.path}`,
      path: input.path,
    } };
  }
  const injectAgentsMd = parseOptionalBoolean(frontmatter.injectAgentsMd);
  // `model: providerId/modelId` + 独立 `thoughtLevel` 键写进 AgentSummary
  // （照 ZCode `parseSubagentMarkdownSelection`：两个 frontmatter 键合并成
  // `ModelSelection.options.reasoningLevel`），child 会话按它选型。
  const parsedModel = parseAgentModelValue(frontmatter.model);
  const thoughtLevel =
    typeof frontmatter.thoughtLevel === "string"
      ? frontmatter.thoughtLevel.trim()
      : "";
  const modelSelection = parsedModel
    ? thoughtLevel
      ? { ...parsedModel, options: { reasoningLevel: thoughtLevel } }
      : parsedModel
    : undefined;

  return {
    agent: {
      id: createAgentStateId({ name, scope: input.scope, source }),
      name,
      description,
      systemPrompt: parsed.body.trim(),
      ...(color ? { color } : {}),
      ...(modelSelection ? { modelSelection } : {}),
      ...(tools ? { tools } : {}),
      ...(disallowedTools ? { disallowedTools } : {}),
      ...(permissionMode ? { permissionMode } : {}),
      ...(maxTurns ? { maxTurns } : {}),
      ...(injectAgentsMd !== undefined ? { injectAgentsMd } : {}),
      path: input.path,
      scope: input.scope,
      source,
      enabled: true,
      // 只有内置 agent 真正不可编辑；workspace / user 的 profile 都能改。
      readOnly: input.scope === "built-in",
    },
  };
}

/** 把配置序列化成 Markdown（ZCode `serializeSubagentMarkdown`）。 */
export function serializeSubagentMarkdown(config: SubAgentConfig): string {
  const lines: string[] = [
    `name: "${escapeYamlString(config.name)}"`,
    `description: "${escapeYamlString(config.description)}"`,
  ];
  appendScalar(lines, "color", config.color);
  appendScalar(lines, "model", config.model);
  // 照 ZCode `serializeSubagentMarkdown`：推理档位是独立的 thoughtLevel 键，
  // 由解析器与 model 合并回 ModelSelection.options.reasoningLevel。
  appendScalar(lines, "thoughtLevel", config.thoughtLevel);
  appendList(lines, "tools", config.tools);
  appendList(lines, "disallowedTools", config.disallowedTools);
  appendScalar(lines, "permissionMode", config.permissionMode);
  if (config.maxTurns !== undefined) lines.push(`maxTurns: ${config.maxTurns}`);
  if (config.injectAgentsMd !== undefined) {
    lines.push(`injectAgentsMd: ${config.injectAgentsMd ? "true" : "false"}`);
  }
  return `---\n${lines.join("\n")}\n---\n${formatBody(config.systemPrompt)}`;
}

/**
 * 校验用户可写的 agent 配置（ZCode `validateUserAgentConfig` 逐字）：
 * 名字 3–50 字符、只允许字母数字连字符；description / systemPrompt 非空。
 */
export function validateUserAgentConfig(config: SubAgentConfig): void {
  const trimmedName = config.name.trim();
  const nameRegex = /^[a-zA-Z0-9-]+$/;
  if (trimmedName.length < 3 || trimmedName.length > 50) {
    throw new Error("Name must be between 3 and 50 characters");
  }
  if (!nameRegex.test(trimmedName)) {
    throw new Error("Name can only contain letters, numbers, and hyphens");
  }
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(trimmedName)) {
    throw new Error("This name is reserved on Windows");
  }
  if (config.description.trim().length === 0) {
    throw new Error("Description is required");
  }
  if (config.systemPrompt.trim().length === 0) {
    throw new Error("System prompt is required");
  }
}

/** 内置名不可被用户文件占用（ZCode `assertNotBuiltInName`）。 */
export function assertNotBuiltInName(name: string): void {
  if ([...BUILT_IN_AGENT_NAMES].some((entry) => entry.toLowerCase() === name.trim().toLowerCase())) {
    throw new Error(`Agent name "${name.trim()}" is reserved by a built-in agent`);
  }
}

// ── frontmatter 解析 ────────────────────────────────────────────────────────

function splitMarkdownFrontmatter(content: string): {
  body: string;
  frontmatter?: string;
} {
  const normalized = content.replace(/^\uFEFF/u, "").replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (lines[0]?.trim() !== "---") return { body: normalized };
  const endIndex = lines.findIndex(
    (line, index) => index > 0 && line.trim() === "---",
  );
  if (endIndex < 0) return { body: normalized };
  return {
    frontmatter: lines.slice(1, endIndex).join("\n"),
    body: lines.slice(endIndex + 1).join("\n"),
  };
}

/**
 * 宽松读取与严格解析合并（ZCode `parseRuntimeCompatibleFrontmatter`）。
 *
 * Vela 没有 YAML 库，只有宽松读取；`mcpServers` 这类结构化数组 Vela 不消费，
 * 解析时忽略即可（序列化侧 Vela 也不写它）。
 */
function parseRuntimeCompatibleFrontmatter(
  frontmatter: string,
): Record<string, unknown> {
  return parseLooseFrontmatter(frontmatter);
}

function parseLooseFrontmatter(frontmatter: string): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  const lines = frontmatter.split(/\r?\n/u);
  let pendingListKey: string | undefined;

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (!line.trim() || line.trimStart().startsWith("#")) continue;

    const listMatch = line.match(/^\s*-\s+(.*)$/u);
    if (listMatch && pendingListKey) {
      const existing = Array.isArray(values[pendingListKey])
        ? (values[pendingListKey] as unknown[])
        : [];
      values[pendingListKey] = [
        ...existing,
        parseScalarValue(listMatch[1] ?? ""),
      ];
      continue;
    }

    pendingListKey = undefined;
    const keyValue = line.match(/^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.*)$/u);
    if (!keyValue) continue;
    const key = keyValue[1]!;
    const rawValue = keyValue[2] ?? "";
    if (rawValue.trim() === "") {
      values[key] = [];
      pendingListKey = key;
      continue;
    }
    values[key] = parseScalarValue(rawValue);
  }

  return values;
}

function parseScalarValue(rawValue: string): unknown {
  const value = stripInlineComment(rawValue.trim());
  if (value === "true") return true;
  if (value === "false") return false;
  if (/^\d+$/u.test(value)) return Number(value);
  if (value.startsWith("[") && value.endsWith("]")) {
    return splitTopLevelList(value.slice(1, -1)).map((item) =>
      unquoteScalar(stripInlineComment(item.trim())),
    );
  }
  return unquoteScalar(value);
}

function stripInlineComment(value: string): string {
  let quote: string | undefined;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if ((char === '"' || char === "'") && value[index - 1] !== "\\") {
      quote = quote === char ? undefined : (quote ?? char);
    }
    if (!quote && char === "#" && /\s/u.test(value[index - 1] ?? "")) {
      return value.slice(0, index).trimEnd();
    }
  }
  return value;
}

function splitTopLevelList(value: string): string[] {
  const items: string[] = [];
  let current = "";
  let quote: string | undefined;
  let parenDepth = 0;
  for (const char of value) {
    if ((char === '"' || char === "'") && !quote) {
      quote = char;
      current += char;
      continue;
    }
    if (quote === char) {
      quote = undefined;
      current += char;
      continue;
    }
    if (!quote && char === "(") parenDepth += 1;
    if (!quote && char === ")") parenDepth = Math.max(0, parenDepth - 1);
    if (!quote && parenDepth === 0 && char === ",") {
      if (current.trim()) items.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim()) items.push(current.trim());
  return items;
}

function unquoteScalar(value: string): string {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    const inner = value.slice(1, -1);
    // 双引号值的反斜杠转义由本仓序列化器写出（`\\` / `\"` / `\n` / `\r`），
    // 读回时必须还原，否则「保存一次再打开」会把转义字符累积进字段。
    // ZCode 走真 YAML 解析，天然还原；Vela 没有 YAML 库，在这里补上。
    return value.startsWith('"') ? unescapeDoubleQuoted(inner) : inner;
  }
  return value;
}

function unescapeDoubleQuoted(value: string): string {
  let result = "";
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (char !== "\\") {
      result += char;
      continue;
    }
    const next = value[index + 1];
    if (next === undefined) {
      result += char;
      continue;
    }
    index += 1;
    if (next === "n") result += "\n";
    else if (next === "r") result += "\r";
    else if (next === "t") result += "\t";
    else result += next;
  }
  return result;
}

function missingRequiredDiagnostic(
  field: string,
  path: string,
): { diagnostic: AgentDiagnostic } {
  return {
    diagnostic: {
      code: "agent_missing_required_frontmatter",
      message: `Agent frontmatter must include ${field}: ${path}`,
      path,
    },
  };
}

function scalarString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : undefined;
}

function normalizeEnum<T extends string>(
  value: unknown,
  valid: Set<T>,
): T | undefined {
  const raw = scalarString(value);
  return raw && valid.has(raw as T) ? (raw as T) : undefined;
}

function parseOptionalBoolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (value.toLowerCase() === "true") return true;
    if (value.toLowerCase() === "false") return false;
  }
  return undefined;
}

function normalizePositiveInteger(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value > 0)
    return value;
  if (typeof value === "string" && /^\d+$/u.test(value)) {
    const parsed = Number(value);
    return parsed > 0 ? parsed : undefined;
  }
  return undefined;
}

/** `providerId/modelId`；`inherit` 等占位值视为未设置（ZCode 同容忍度）。 */
export function parseAgentModelValue(
  value: unknown,
): { providerId: string; modelId: string } | undefined {
  const raw = scalarString(value);
  if (!raw || raw.toLowerCase() === "inherit" || raw.toLowerCase() === "default") {
    return undefined;
  }
  const separator = raw.indexOf("/");
  if (separator < 1) return undefined;
  const providerId = raw.slice(0, separator).trim();
  const modelId = raw.slice(separator + 1).trim();
  if (!providerId || !modelId) return undefined;
  return { providerId, modelId };
}

function parseToolSpecList(value: unknown): string[] | null | undefined {
  if (Array.isArray(value)) {
    if (!value.every((item): item is string => typeof item === "string")) return null;
    return value.map(item => item.trim()).filter(Boolean);
  }
  if (value === undefined) return undefined;
  if (typeof value !== "string") return null;

  const result: string[] = [];
  let current = "";
  let parenDepth = 0;
  for (const char of value) {
    if (char === "(") parenDepth += 1;
    if (char === ")") parenDepth = Math.max(0, parenDepth - 1);
    if (parenDepth === 0 && (char === "," || /\s/u.test(char))) {
      if (current.trim()) result.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim()) result.push(current.trim());
  return result;
}

// ── 序列化辅助 ──────────────────────────────────────────────────────────────

function appendScalar(
  lines: string[],
  key: string,
  value: string | undefined,
): void {
  if (value === undefined || value.length === 0) return;
  lines.push(`${key}: ${formatYamlScalar(value)}`);
}

function appendList(
  lines: string[],
  key: string,
  values: readonly string[] | undefined,
): void {
  if (!values) return;
  if (values.length === 0) {
    lines.push(`${key}: []`);
    return;
  }
  lines.push(`${key}:`);
  for (const value of values) lines.push(`  - ${formatYamlScalar(value)}`);
}

function formatYamlScalar(value: string): string {
  // `*` 与含 `: ` 的工具模式在 YAML plain scalar 里会被当成 alias/map，
  // 必须加引号，保证写出的文件能被自己的解析器读回。
  if (isSafePlainYamlScalar(value)) return value;
  return `"${escapeYamlString(value)}"`;
}

function isSafePlainYamlScalar(value: string): boolean {
  if (value.length === 0 || value.trim() !== value) return false;
  if (/^(?:false|null|true|~)$/iu.test(value)) return false;
  if (/^[-+]?(?:\d+|\d*\.\d+)(?:e[-+]?\d+)?$/iu.test(value)) return false;
  if (/^[*?:,[\]{}&!|>'"%@`-]/u.test(value)) return false;
  if (value.includes("#") || /:\s/u.test(value)) return false;
  return /^[A-Za-z0-9_./@*][A-Za-z0-9_./@*\s()-]*$/u.test(value);
}

function escapeYamlString(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r");
}

function formatBody(systemPrompt: string): string {
  const body = systemPrompt.trim();
  return body.length > 0 ? `\n${body}\n` : "\n";
}
