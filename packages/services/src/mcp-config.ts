import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { z } from "zod";
import { mcpServerConfigSchema, type McpServerConfig } from "@vela/shared";

/**
 * MCP 服务器配置的落盘形态。
 *
 * 用 `mcpServers` 作为顶层键，照 MCP 生态的通用约定（Claude Desktop / ZCode
 * 的 `.mcp.json` 都是这个形状），用户已有的配置文件可以直接拷过来。
 *
 * 为什么先做文件而不是数据库表：ZCode 的服务器配置来源就是文件（用户级 +
 * 项目级），文件能被版本控制、能被手工审查；而 Vela 当前的数据库只存
 * 会话/项目/Provider。等需要多窗口同步编辑时再引入表，届时这个 schema
 * 直接复用。
 *
 * 与 ZCode 的差异：ZCode 允许宽松的 `[key: string]: any` 以兼容多家 CLI
 * 配置文件；Vela 只读自己的文件，因此用严格判别联合，配置写错在加载时就报，
 * 而不是等到连接时才发现 `type` 拼错。
 */

export const mcpConfigFileSchema = z
  .object({
    mcpServers: z.record(z.string().min(1), mcpServerConfigSchema).default({}),
  })
  .strict();

export type McpConfigFile = z.infer<typeof mcpConfigFileSchema>;

export interface LoadedMcpConfig {
  servers: Record<string, McpServerConfig>;
  /** 配置文件存在但解析失败时的原因；调用方据此提示用户，而不是静默当空配置。 */
  error?: string;
}

export function loadMcpConfig(filePath: string): LoadedMcpConfig {
  try {
    const raw: unknown = JSON.parse(readFileSync(filePath, "utf8"));
    const parsed = mcpConfigFileSchema.safeParse(raw);
    if (!parsed.success) {
      return { servers: {}, error: formatIssues(parsed.error) };
    }
    return { servers: parsed.data.mcpServers };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { servers: {} };
    // JSON.parse can include fragments of headers or environment values in its message.
    return { servers: {}, error: error instanceof SyntaxError
      ? "JSON 格式不正确。请修正应用数据目录中的 mcp.json，再刷新列表。"
      : "无法读取应用数据目录中的 mcp.json。请检查文件访问权限，再刷新列表。" };
  }
}

export function saveMcpConfig(filePath: string, servers: Record<string, McpServerConfig>): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const payload: McpConfigFile = { mcpServers: servers };
  const temporary = `${filePath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(payload, null, 2) + "\n", { encoding: "utf8", mode: 0o600, flag: "wx" });
    renameSync(temporary, filePath);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => (issue.path.length > 0 ? issue.path.join(".") + ": " : "") + issue.message)
    .join("; ");
}
