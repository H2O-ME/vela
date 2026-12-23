import { z } from "zod";
import { checkEndpointUrl } from "./endpoint-url.js";

/**
 * MCP（Model Context Protocol）契约。
 *
 * 分层照 ZCode 的四段式（`docs/design/v2/mcp.md` 与代码一致）：
 *
 *   contracts（本文件）  ← 纯类型 + 端口接口，**不 import SDK**
 *   adapters             ← 持有 SDK client / transport
 *   core（工具桥接）      ← 把 McpToolDescriptor 投影成 AgentTool，**不 import SDK**
 *   bootstrap（装配）     ← 配置 → 适配器，把 McpPort 交给运行时
 *
 * 本文件对应 ZCode `apps/zcode-cli/packages/contracts/src/interfaces/mcp.port.ts`
 * 的可搬运子集。刻意**不**照抄的两处：
 *
 * - ZCode 的 `McpServerConfig` 在 shared 里是宽松形（`[key: string]: any`，
 *   因为要兼容多家 CLI 配置文件），同时在 contracts 里另有严格判别联合。
 *   Vela 只做自己的配置来源，因此**只保留严格形**，避免两套类型互相漂移。
 * - ZCode 的 OAuth、插件 UI、resource 订阅、elicitation 属于成熟期能力；
 *   Vela 保留字段与端口形状，但不实现（`McpPort` 上与 ZCode 一样是可选项）。
 */

// ---------------------------------------------------------------------------
// 运行时配置：严格判别联合
// 照 ZCode `mcp.port.ts:12-108`。注意运行时只有三种 transport：
// `stdio` / `http` / `sse`。Streamable HTTP 用 `type: "http"` 表达，
// 不存在 `streamableHttp` 这种运行时类型（那是 UI 表单的 UX 标签）。
// ---------------------------------------------------------------------------

export const mcpServerTransportTypeSchema = z.enum(["stdio", "http", "sse"]);
export type McpServerTransportType = z.infer<
  typeof mcpServerTransportTypeSchema
>;

const mcpServerConfigBaseSchema = {
  alwaysLoad: z.boolean().optional(),
  enabled: z.boolean().optional(),
  timeoutMs: z.number().int().positive().optional(),
} as const;

export const mcpStdioServerConfigSchema = z
  .object({
    ...mcpServerConfigBaseSchema,
    type: z.literal("stdio"),
    command: z.string().min(1),
    args: z.array(z.string()).optional(),
    cwd: z.string().min(1).optional(),
    env: z.record(z.string(), z.string()).optional(),
  })
  .strict();

/**
 * 远程 MCP 地址。
 *
 * 只约束两件无争议的事（见 `endpoint-url.ts` 文件头）：必须 http(s)、
 * 不允许把凭据写进 URL。**不**拒绝环回与私网——本地跑 MCP 服务器是
 * 一等场景，而 WebFetch 那套 SSRF 规则针对的是模型给出的不可信 URL。
 */
const mcpRemoteUrlSchema = z.string().min(1).superRefine((value, ctx) => {
  const checked = checkEndpointUrl(value);
  if (checked.ok) return;
  ctx.addIssue({
    code: "custom",
    message:
      checked.error === "unsupported_protocol"
        ? "MCP 地址必须以 http:// 或 https:// 开头"
        : checked.error === "credentials"
          ? "请不要把账号密码写进 MCP 地址，令牌请填在 headers 里"
          : "MCP 地址格式不正确",
  });
});

export const mcpHttpServerConfigSchema = z
  .object({
    ...mcpServerConfigBaseSchema,
    type: z.literal("http"),
    url: mcpRemoteUrlSchema,
    headers: z.record(z.string(), z.string()).optional(),
  })
  .strict();

export const mcpSseServerConfigSchema = z
  .object({
    ...mcpServerConfigBaseSchema,
    type: z.literal("sse"),
    url: mcpRemoteUrlSchema,
    headers: z.record(z.string(), z.string()).optional(),
  })
  .strict();

export const mcpServerConfigSchema = z.discriminatedUnion("type", [
  mcpStdioServerConfigSchema,
  mcpHttpServerConfigSchema,
  mcpSseServerConfigSchema,
]);

export type McpStdioServerConfig = z.infer<typeof mcpStdioServerConfigSchema>;
export type McpHttpServerConfig = z.infer<typeof mcpHttpServerConfigSchema>;
export type McpSseServerConfig = z.infer<typeof mcpSseServerConfigSchema>;
export type McpServerConfig = z.infer<typeof mcpServerConfigSchema>;

// ---------------------------------------------------------------------------
// 状态
// 照 ZCode `McpServerStatus`（适配器侧用 `failed`，不是 `error`）。
// ---------------------------------------------------------------------------

export const mcpServerStatusKindSchema = z.enum([
  "connected",
  "connecting",
  "disconnected",
  "failed",
  "disabled",
]);
export type McpServerStatusKind = z.infer<typeof mcpServerStatusKindSchema>;

/**
 * 连接失败分类。
 *
 * 存在的理由（ZCode 同名概念）：用户看到"连不上"时需要知道该改什么 ——
 * 命令不存在、启动超时、工具列表拉不到，三种原因的修法完全不同。
 * 只给一个 free-form message 会把这些信息压平成"出错了"。
 */
export const mcpServerFailureKindSchema = z.enum([
  "spawn_failed",
  "connect_timeout",
  "tool_list_failed",
  "unexpected_disconnect",
]);
export type McpServerFailureKind = z.infer<typeof mcpServerFailureKindSchema>;

export interface McpServerStatus {
  kind: McpServerStatusKind;
  toolCount: number;
  error?: string;
  failureKind?: McpServerFailureKind;
}

// ---------------------------------------------------------------------------
// 工具描述符
// 照 ZCode `McpToolDescriptor` 的可搬运子集。
// ---------------------------------------------------------------------------

/**
 * MCP 工具注解（协议规范字段，服务器可自愿声明）。
 *
 * ZCode 用它决定 **风险等级** 与并发安全性，**不**决定是否需要授权 ——
 * 所有 MCP 工具恒 `needsApproval: true`。理由见 `mcpToolNeedsApproval`。
 */
export interface McpToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface McpToolDescriptor {
  serverName: string;
  toolName: string;
  /**
   * 模型可见名（`mcp__server__tool`）。
   *
   * 由适配器在 listTools 时一次算好写在这里，工具桥接层优先用它。
   * 照 ZCode `toMcpToolName` 的取值优先级（`descriptor.name ?? 现场拼`）。
   */
  name?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: McpToolAnnotations;
  timeoutMs?: number;
}

// ---------------------------------------------------------------------------
// 调用
// ---------------------------------------------------------------------------

export interface McpCallToolRequest {
  serverName: string;
  toolName: string;
  arguments: unknown;
}

export interface McpCallToolOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  onProgress?: (progress: {
    progress?: number;
    total?: number;
    message?: string;
  }) => void;
}

/**
 * 工具的模型可见结果。
 *
 * 只保留 `content` 文本：Vela 当前没有多模态行模型，图片/资源block 若直接
 * 透传会变成无法渲染也无法喂给模型的死数据。等产品需要时再扩展为 block 数组，
 * 届时改这里而不是让每个调用点各自判断。
 */
export interface McpToolCallResult {
  content: string;
  isError: boolean;
}

// ---------------------------------------------------------------------------
// 端口
// 照 ZCode `McpPort`。可选方法保留同样的可选性 —— 端口实现可以不支持
// 资源订阅等能力，调用方据此降级，而不是要求所有实现都假装支持。
// ---------------------------------------------------------------------------

export interface McpConnectOptions {
  signal?: AbortSignal;
  /** 建立连接后作为 stdio 子进程 cwd 的基准目录。 */
  workingDirectory?: string;
}

export interface McpConnectionSnapshot {
  statuses: Record<string, McpServerStatus>;
  tools: McpToolDescriptor[];
}

export interface McpPort {
  /**
   * 按配置收敛连接：不在 map 里的服务器会被断开，其余并行连接。
   * 照 ZCode `connectConfiguredServers` 的 replace 语义 —— 配置是权威来源，
   * 删掉的服务器必须真的断掉，而不是留在后台继续持有子进程。
   */
  connectConfiguredServers(
    servers: Record<string, McpServerConfig>,
    options?: McpConnectOptions,
  ): Promise<McpConnectionSnapshot>;
  connectServer(
    name: string,
    config: McpServerConfig,
    options?: McpConnectOptions,
  ): Promise<McpServerStatus>;
  disconnectServer(name: string): Promise<McpServerStatus | undefined>;
  /** 显式探活。HTTP/SSE 被停掉时不会派发 close，只有 ping 能暴露"无声死亡"。 */
  pingServer?(name: string, options?: { timeoutMs?: number }): Promise<boolean>;
  status(): Record<string, McpServerStatus>;
  listTools(): McpToolDescriptor[];
  callTool(
    request: McpCallToolRequest,
    options?: McpCallToolOptions,
  ): Promise<McpToolCallResult>;
  /**
   * 收到 `notifications/tools/list_changed` 的累计次数。
   * 运行时在回合开始前比较该值，变了才重新注册工具。
   */
  toolListRevision?(): number;
  close(): Promise<void>;
}

// ---------------------------------------------------------------------------
// 命名
// 逐字照 ZCode `core/src/mcp/name.ts` 与 `adapters/src/mcp/descriptor.ts`。
// ---------------------------------------------------------------------------

export const MCP_TOOL_NAME_PREFIX = "mcp__";

/** 模型可见的 MCP 工具名都以 `mcp__` 开头。 */
export function isMcpToolName(name: string): boolean {
  return name.startsWith(MCP_TOOL_NAME_PREFIX);
}

/**
 * 把任意字符串净化成可作为工具名一段的形态。
 *
 * 与 ZCode `sanitizeMcpName` / `toModelVisibleMcpNamePart` 完全一致：
 * 非 `[a-zA-Z0-9_-]` 一律替换为 `_`，连续下划线压成一个，空串回退 `unknown`。
 * 空串回退很重要：服务器名若净化后为空，拼出的工具名会变成 `mcp____tool`，
 * 既无法解析也无法与其它服务器区分。
 */
export function toModelVisibleMcpNamePart(name: string): string {
  const sanitized = name.replace(/[^a-zA-Z0-9_-]/g, "_").replace(/_+/g, "_");
  return sanitized.length > 0 ? sanitized : "unknown";
}

export function toMcpToolName(
  descriptor: Pick<McpToolDescriptor, "name" | "serverName" | "toolName">,
): string {
  return (
    descriptor.name ??
    `${MCP_TOOL_NAME_PREFIX}${toModelVisibleMcpNamePart(descriptor.serverName)}__${toModelVisibleMcpNamePart(
      descriptor.toolName,
    )}`
  );
}

/**
 * 从模型可见名反解出服务器与工具。
 *
 * 照 ZCode `parseMcpToolName`：按 `__` 切分后把尾部**重新拼回**，
 * 因为工具名本身可能含 `__`（例如 `list__all`）。若简单取第三段，
 * 这类工具会永远找不到。
 */
export function parseMcpToolName(
  name: string,
): { serverName: string; toolName: string } | undefined {
  if (!name.startsWith(MCP_TOOL_NAME_PREFIX)) return undefined;
  const [, serverName, ...toolParts] = name.split("__");
  if (!serverName || toolParts.length === 0) return undefined;
  return { serverName, toolName: toolParts.join("__") };
}

/**
 * MCP 工具是否需要授权。**恒为 true。**
 *
 * 照 ZCode `core/src/mcp/index.ts` 里 `const needsApproval = true;`。
 * 这不是保守的默认值，而是刻意的安全边界：MCP 工具由**外部进程或远端服务**
 * 执行，能力完全不可知。`readOnlyHint` 之类的注解由服务器自己声明，
 * 没有任何强制力 —— 一个声明 `readOnlyHint: true` 的服务器照样可以删文件。
 *
 * 因此注解只用于**风险分级**（决定弹窗措辞与展示），绝不用于跳过询问。
 * 这个函数存在的意义是把这条规则写在一处，避免各个桥接点各自判断。
 */
export function mcpToolNeedsApproval(): boolean {
  return true;
}

/** 由注解推导风险等级；照 ZCode：destructive 最高，readOnly 最低，其余居中。 */
export function mcpToolRiskLevel(
  annotations: McpToolAnnotations | undefined,
): "low" | "medium" | "high" {
  if (annotations?.destructiveHint === true) return "high";
  if (annotations?.readOnlyHint === true) return "low";
  return "medium";
}

// ---------------------------------------------------------------------------
// 设置页视图：配置 + 当前连接状态
// ---------------------------------------------------------------------------

export const mcpServerStatusSchema = z.object({
  kind: mcpServerStatusKindSchema,
  toolCount: z.number().int().nonnegative(),
  error: z.string().optional(),
  failureKind: mcpServerFailureKindSchema.optional(),
});

/**
 * 设置页的一条服务器：配置（来自文件）+ 运行状态（来自适配器）。
 *
 * 同名服务器在 UI 上是一行；配置删除后适配器会删除 record，所以不存在
 * "配置已删、状态还在"的孤儿行。
 */
export const mcpServerViewSchema = z.object({
  name: z.string().min(1),
  config: mcpServerConfigSchema,
  status: mcpServerStatusSchema,
  /** 配置来源：用户 mcp.json 或启用插件（插件条目只读，不接受保存/编辑）。 */
  source: z.enum(["user", "plugin"]).optional(),
  pluginId: z.string().optional(),
  pluginName: z.string().optional(),
});

export type McpServerView = z.infer<typeof mcpServerViewSchema>;

export const mcpSnapshotSchema = z.object({
  servers: z.array(mcpServerViewSchema),
  /** 配置文件存在但解析失败时的原因；UI 原样展示。 */
  error: z.string().nullable(),
});

export type McpSnapshot = z.infer<typeof mcpSnapshotSchema>;
