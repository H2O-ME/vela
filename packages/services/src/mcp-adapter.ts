import {
  Client,
  SSEClientTransport,
  StreamableHTTPClientTransport,
  type Tool as McpSdkTool,
  type Transport as McpSdkTransport,
} from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import {
  type McpCallToolOptions,
  type McpCallToolRequest,
  type McpToolCallResult,
  type McpConnectionSnapshot,
  type McpConnectOptions,
  type McpPort,
  type McpServerConfig,
  type McpServerFailureKind,
  type McpServerStatus,
  type McpToolDescriptor,
} from "@vela/shared";
import {
  asArgumentsObject,
  normalizeToolCallResult,
  normalizeToolDescriptor,
} from "./mcp-descriptor.js";
import {
  filterEnv,
  isNotConnectedError,
  isPeerAnsweredError,
  isTimeoutError,
  safeMcpErrorMessage,
  sameConfig,
  withTimeout,
} from "./mcp-adapter-support.js";

/**
 * MCP 适配器：唯一持有 MCP SDK 的地方。
 *
 * 分层照 ZCode `apps/zcode-cli/packages/adapters/src/mcp/index.ts`：
 * - 本文件是唯一 import SDK 的文件；契约层与工具桥接层都不认识 SDK。
 * - 每个已启用服务器一条连接，启动时在后台建立，后续调用复用。
 *
 * 与 ZCode 的差异（明确记录，避免被误认为遗漏）：
 * - 不实现 OAuth（ZCode 有 authorization_code / client_credentials 两套流程）。
 *   `headers` 已能覆盖静态令牌场景；OAuth 需要 localhost 回调服务器与凭据存储，
 *   属于产品成熟期能力。
 * - 不实现插件 UI 资源（`ui://`）、resource 订阅、elicitation。
 *   端口上保留可选性，未来实现时不改调用方。
 * - 不做连接池租约（ZCode 的 pool.ts 用于多会话共享同一服务器进程）。
 *   Vela 目前一个 Host 一个适配器实例，进程内天然共享；多会话隔离等真有
 *   需求时再引入，而不是先写一层没人验证的引用计数。
 */

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_PING_TIMEOUT_MS = 5_000;
const CLIENT_NAME = "vela";
const CLIENT_VERSION = "0.1.0";

interface McpServerRecord {
  /** 服务器名。存一份而不是从 Map 反查：tools/list_changed 的异步回调里只有 record。 */
  serverName: string;
  config: McpServerConfig;
  status: McpServerStatus;
  tools: McpToolDescriptor[];
  client?: Client;
  transport?: McpSdkTransport;
  /** 进行中的连接任务；并发 connect 复用同一个，避免拉起两个子进程。 */
  connecting?: Promise<McpServerStatus>;
  abort?: AbortController;
}

export interface McpAdapterOptions {
  /**
   * 传给 stdio 子进程的环境变量。
   *
   * 必填而不是默认继承 `process.env`：Host 进程里可能有仅内部使用的凭证，
   * 让任意 MCP 服务器都能读到等于绕过权限系统（与 bash 工具同一条边界）。
   */
  env: NodeJS.ProcessEnv;
  /**
   * 注入点，便于测试；默认指向 SDK 的 Client（带 tools listChanged 订阅：
   * 服务器通知工具变化时 SDK 自动重拉列表并回调，适配器据此替换快照）。
   */
  createClient?: (options: {
    onToolsChanged: (tools: readonly McpSdkTool[]) => void;
  }) => Client;
  logger?: {
    info(message: string, data?: Record<string, unknown>): void;
    warn(message: string, data?: Record<string, unknown>): void;
  };
}

export class McpAdapter implements McpPort {
  private readonly records = new Map<string, McpServerRecord>();
  private closed = false;
  private readonly env: NodeJS.ProcessEnv;
  private readonly createClient: (options: {
    onToolsChanged: (tools: readonly McpSdkTool[]) => void;
  }) => Client;
  private readonly logger: McpAdapterOptions["logger"];
  /**
   * tools/list_changed 的累计次数。
   *
   * 用计数器而不是布尔标记：运行时在回合开始前比较该值，只有变化时才重新
   * 注册工具。布尔标记在读一次后就被消费方清掉，两个读者会互相偷事件。
   */
  private listRevision = 0;

  constructor(options: McpAdapterOptions) {
    this.env = options.env;
    // tools listChanged（ZCode `MCP_NOTIFICATION_TOOLS_LIST_CHANGED` 的同职责）：
    // 服务器通知后 SDK 自动重拉并回调；autoRefresh 默认开，error 时保留旧表。
    this.createClient =
      options.createClient ??
      (({ onToolsChanged }) =>
        new Client(
          { name: CLIENT_NAME, version: CLIENT_VERSION },
          {
            listChanged: {
              tools: {
                onChanged: (error, tools) => {
                  if (error) return;
                  onToolsChanged(tools ?? []);
                },
              },
            },
          },
        ));
    this.logger = options.logger;
  }

  async connectConfiguredServers(
    servers: Record<string, McpServerConfig>,
    options: McpConnectOptions = {},
  ): Promise<McpConnectionSnapshot> {
    // 配置是权威来源：先断开已不在配置里的服务器，并**删除 record**。
    // 漏掉删除的表现是"用户删掉了服务器，但状态列表里还留着一个 disconnected
    // 条目"——配置里已经不存在的名字不应该继续出现在 status() 里。
    for (const [name, record] of [...this.records]) {
      if (name in servers) continue;
      this.records.delete(name);
      await this.closeRecord(record);
    }

    const entries = Object.entries(servers);
    const statuses = await Promise.all(
      entries.map(async ([name, config]) => {
        const status = await this.connectServer(name, config, options);
        return [name, status] as const;
      }),
    );

    return {
      statuses: Object.fromEntries(statuses),
      tools: await this.collectTools(),
    };
  }

  async connectServer(
    name: string,
    config: McpServerConfig,
    options: McpConnectOptions = {},
  ): Promise<McpServerStatus> {
    if (this.closed) throw new Error("mcp.closed");
    const existing = this.records.get(name);
    // enabled: false 不建立连接，但要留一条 record，让 UI 能看到"它被禁用了"，
    // 而不是从列表里凭空消失。
    if (config.enabled === false) {
      const status: McpServerStatus = { kind: "disabled", toolCount: 0 };
      this.records.set(name, { serverName: name, config, status, tools: [] });
      if (existing) await this.closeRecord(existing);
      return status;
    }

    // 已经连上且配置没变：直接复用。配置变了必须重连，否则用户改了 command
    // 却继续用旧进程，属最难排查的一类问题。
    if (
      existing?.client &&
      existing.status.kind === "connected" &&
      sameConfig(existing.config, config)
    ) {
      return existing.status;
    }
    if (existing?.connecting && sameConfig(existing.config, config)) return existing.connecting;

    const abort = new AbortController();
    options.signal?.throwIfAborted();
    const cancelConnect = () => abort.abort();
    options.signal?.addEventListener("abort", cancelConnect, { once: true });

    const record: McpServerRecord = {
      serverName: name,
      config,
      status: { kind: "connecting", toolCount: 0 },
      tools: [],
      abort,
    };
    this.records.set(name, record);

    const connecting = (async () => {
      if (existing) await this.closeRecord(existing);
      abort.signal.throwIfAborted();
      return this.openConnection(name, record, options.workingDirectory);
    })().finally(() => {
      options.signal?.removeEventListener("abort", cancelConnect);
      record.connecting = undefined;
    });
    record.connecting = connecting;
    return connecting;
  }

  async disconnectServer(name: string): Promise<McpServerStatus | undefined> {
    const record = this.records.get(name);
    if (!record) return undefined;
    const status: McpServerStatus = { kind: "disconnected", toolCount: 0 };
    this.records.set(name, {
      serverName: name,
      config: record.config,
      status,
      tools: [],
    });
    await this.closeRecord(record);
    return status;
  }

  /**
   * 显式探活。
   *
   * ZCode 的注释解释了为什么必须有这个方法：HTTP/SSE 服务器被停掉时
   * 不会派发 close 事件，`status()` 会长期停在 connected，直到下一次
   * 调用才突兀地失败。ping 是唯一能提前暴露"无声死亡"的手段。
   *
   * 失败时**必须**写成 `failed` + failureKind（ZCode `invalidateConnection`
   * 同语义）：旧实现写 `disconnected`，而设置页只在 `case "failed"` 里读
   * failureKind，于是探活越用、用户能看到的信息越少——分类文案与原始 error
   * 一起消失，只剩一句"已断开"。
   */
  async pingServer(
    name: string,
    options: { timeoutMs?: number } = {},
  ): Promise<boolean> {
    const record = this.records.get(name);
    if (!record?.client || record.status.kind !== "connected") return false;
    try {
      await withTimeout(
        record.client.ping(),
        options.timeoutMs ?? DEFAULT_PING_TIMEOUT_MS,
        `MCP server ${name} did not answer ping`,
      );
      return this.records.get(name) === record && Boolean(record.client);
    } catch (error) {
      if (this.records.get(name) !== record || !record.client) return false;
      // server 回了 JSON-RPC 错误（例如未实现 ping）说明连接本身是活的，
      // 不能据此拆连接（ZCode `isPeerAnsweredError` 同判断）。
      if (isPeerAnsweredError(error)) return true;
      await this.closeRecord(record);
      this.fail(name, record, error, "unexpected_disconnect");
      return false;
    }
  }

  /**
   * 设置页「刷新状态」的探活 + 恢复（ZCode `revalidateConnection`）。
   *
   * 与 `pingServer` 的区别是**会重连**：ZCode 的刷新走 connect 路径，
   * 先 ping，活则复用，死则 `startConnection` 重连并恢复到 connected。
   * 只有 ping 不重连的话，一次瞬时断连之后除了改配置再保存就没有恢复入口。
   */
  async revalidateServer(
    name: string,
    config: McpServerConfig,
    options: McpConnectOptions = {},
  ): Promise<McpServerStatus> {
    const record = this.records.get(name);
    // 进行中的连接 / 已禁用只报告当前状态，重复刷新不能替换已有任务。
    if (record?.status.kind === "connecting" || record?.status.kind === "disabled") {
      return record.status;
    }
    if (record?.status.kind === "connected") {
      // 探测无副作用；活则直接复用当前连接。
      const alive = await this.pingServer(name);
      const afterPing = this.records.get(name);
      // 等待探活时，设置页可能已替换或删除服务器。只恢复被探测的那条连接。
      if (afterPing !== record) {
        return afterPing?.status ?? { kind: "disconnected", toolCount: 0 };
      }
      if (alive) return record.status;
      // pingServer 已把状态落成 failed 并关闭连接，这里继续走重连。
    }
    return this.connectServer(name, config, options);
  }

  status(): Record<string, McpServerStatus> {
    return Object.fromEntries(
      [...this.records].map(([name, record]) => [name, record.status]),
    );
  }

  listTools(): McpToolDescriptor[] {
    return this.collectToolsFromRecords();
  }

  toolListRevision(): number {
    return this.listRevision;
  }

  async callTool(
    request: McpCallToolRequest,
    options: McpCallToolOptions = {},
  ): Promise<McpToolCallResult> {
    const record = await this.resolveConnectedRecord(
      request.serverName,
      options.signal,
    );
    const client = record.client;
    if (!client) throw new Error("mcp.not-connected");

    const timeoutMs =
      options.timeoutMs ?? record.config.timeoutMs ?? DEFAULT_TIMEOUT_MS;

    try {
      const result = await withTimeout(
        client.callTool(
          {
            name: request.toolName,
            arguments: asArgumentsObject(request.arguments),
          },
          {
            signal: options.signal,
            timeout: timeoutMs,
            onprogress: (progress) => {
              options.onProgress?.({
                progress:
                  typeof progress.progress === "number"
                    ? progress.progress
                    : undefined,
                total:
                  typeof progress.total === "number"
                    ? progress.total
                    : undefined,
                message:
                  typeof progress.message === "string"
                    ? progress.message
                    : undefined,
              });
            },
          },
        ),
        timeoutMs,
        `MCP tool ${request.serverName}/${request.toolName} timed out after ${timeoutMs}ms`,
      );

      return normalizeToolCallResult(result);
    } catch (error) {
      // 已交给远端的操作可能已经生效；把断开状态交给下一次显式调用恢复。
      if (
        isNotConnectedError(error) &&
        this.records.get(request.serverName) === record &&
        record.client === client
      ) {
        await this.closeRecord(record);
        this.fail(request.serverName, record, error, "unexpected_disconnect");
      }
      const message = safeMcpErrorMessage(error, record.config);
      if (error instanceof Error && message === error.message) throw error;
      const sanitized = new Error(message);
      if (error instanceof Error) sanitized.name = error.name;
      throw sanitized;
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    const records = [...this.records.values()];
    this.records.clear();
    await Promise.all(records.map((record) => this.closeRecord(record)));
  }

  // -------------------------------------------------------------------------

  private async openConnection(
    name: string,
    record: McpServerRecord,
    workingDirectory?: string,
  ): Promise<McpServerStatus> {
    const config = record.config;
    const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;

    let transport: McpSdkTransport;
    try {
      transport = this.createTransport(config, workingDirectory);
    } catch (error) {
      return this.fail(name, record, error, "spawn_failed");
    }

    const client = this.createClient({
      onToolsChanged: (changed) => {
        const current = this.records.get(name);
        if (!current || current.client !== client) return;
        current.tools = changed.map((tool) =>
          normalizeToolDescriptor(name, tool, config.timeoutMs),
        );
        current.status = { kind: "connected", toolCount: current.tools.length };
        // 只有真的拿到新列表才递增：运行时看到 revision 变化时，
        // 新工具表保证已经落进快照（ZCode toolsVersion 同语义）。
        this.bumpToolListRevision();
        this.logger?.info("mcp tool list changed", {
          server: name,
          tools: current.tools.length,
        });
      },
    });
    record.client = client;
    record.transport = transport;

    try {
      await withTimeout(
        client.connect(transport),
        timeoutMs,
        `MCP server ${name} connection timed out after ${timeoutMs}ms`,
        record.abort?.signal,
      );
    } catch (error) {
      await this.closeRecord(record);
      return this.fail(
        name,
        record,
        error,
        isTimeoutError(error) ? "connect_timeout" : "spawn_failed",
      );
    }

    let tools: McpToolDescriptor[];
    try {
      const listed = await withTimeout(
        client.listTools(),
        timeoutMs,
        `MCP server ${name} tool listing timed out after ${timeoutMs}ms`,
        record.abort?.signal,
      );
      tools = listed.tools.map((tool) =>
        normalizeToolDescriptor(name, tool, config.timeoutMs),
      );
    } catch (error) {
      await this.closeRecord(record);
      return this.fail(name, record, error, "tool_list_failed");
    }

    // 意外断连必须显式化：不挂 onclose 的话状态会停在 connected，
    // 后续调用只会抛裸的 "Not connected"，用户完全无从判断发生了什么。
    client.onclose = () => {
      const current = this.records.get(name);
      if (!current || current.client !== client) return;
      current.client = undefined;
      current.transport = undefined;
      this.bumpToolListRevision();
      this.fail(
        name,
        current,
        new Error("MCP server connection closed unexpectedly"),
        "unexpected_disconnect",
      );
    };

    record.status = { kind: "connected", toolCount: tools.length };
    record.tools = tools;
    this.bumpToolListRevision();

    // tools/list_changed 到达时 SDK 已重拉好新列表，这里只负责替换快照并
    // 递增 revision（运行时按它判定是否在轮内重建工具表）。按 client 身份
    // 核对来源：被替换的旧连接迟到的通知不能给同名新连接改表。
    this.logger?.info("mcp server connected", {
      server: name,
      tools: tools.length,
    });
    return record.status;
  }

  /** 工具表实际发生变化（首次列表 / 刷新成功）后递增；运行时据此重建工具表。 */
  private bumpToolListRevision(): void {
    this.listRevision += 1;
  }

  private createTransport(
    config: McpServerConfig,
    workingDirectory?: string,
  ): McpSdkTransport {
    if (config.type === "stdio") {
      return new StdioClientTransport({
        command: config.command,
        args: config.args ?? [],
        cwd: config.cwd ?? workingDirectory,
        // 服务器环境变量覆盖在基准环境之上：服务器自己声明的值优先，
        // 但基准环境（PATH 等）必须存在，否则多数服务器根本起不来。
        env: { ...filterEnv(this.env), ...config.env },
        // 无 stderr 消费者时不能设置 pipe，否则大量日志会堵住子进程及握手。
        stderr: "ignore",
      });
    }

    if (config.type === "http") {
      return new StreamableHTTPClientTransport(new URL(config.url), {
        requestInit: config.headers ? { headers: config.headers } : undefined,
      });
    }

    return new SSEClientTransport(new URL(config.url), {
      requestInit: config.headers ? { headers: config.headers } : undefined,
    });
  }

  private async resolveConnectedRecord(
    serverName: string,
    signal?: AbortSignal,
  ): Promise<McpServerRecord> {
    const record = this.records.get(serverName);
    if (!record) throw new Error("mcp.server-not-found");

    if (record.connecting) {
      await record.connecting;
      return this.records.get(serverName) ?? record;
    }
    if (record.client && record.status.kind === "connected") return record;

    // 断了的连接在调用前重连一次，避免让调用方自己去编排"先 connect 再 call"。
    await this.connectServer(serverName, record.config, { signal });
    return this.records.get(serverName) ?? record;
  }

  private collectTools(): McpToolDescriptor[] {
    return this.collectToolsFromRecords();
  }

  private collectToolsFromRecords(): McpToolDescriptor[] {
    const tools: McpToolDescriptor[] = [];
    for (const record of this.records.values()) {
      if (record.status.kind !== "connected") continue;
      tools.push(...record.tools);
    }
    return tools;
  }

  private fail(
    name: string,
    record: McpServerRecord,
    error: unknown,
    failureKind: McpServerFailureKind,
  ): McpServerStatus {
    // 配置替换或 Host 退出已主动取消本次握手，不覆盖新记录或记录为启动故障。
    if (this.records.get(name) !== record) return { kind: "disconnected", toolCount: 0 };
    const message = safeMcpErrorMessage(error, record.config);
    record.status = {
      kind: "failed",
      toolCount: 0,
      error: message,
      failureKind,
    };
    record.tools = [];
    this.logger?.warn("mcp server connection failed", {
      server: name,
      failureKind,
      error: message,
    });
    return record.status;
  }

  private async closeRecord(record: McpServerRecord): Promise<void> {
    if (record.tools.length) this.bumpToolListRevision();
    record.tools = [];
    record.abort?.abort();
    const client = record.client;
    const transport = record.transport;
    record.client = undefined;
    record.transport = undefined;

    if (client) {
      // 先摘 onclose 再关闭：主动关闭不该触发"意外断连"分支，
      // 否则每次正常断开都会留下一条误导性的 warn 与 disconnected 状态。
      client.onclose = undefined;
      await client.close().catch(() => undefined);
    }
    if (transport) {
      await Promise.resolve()
        .then(() => transport.close())
        .catch(() => undefined);
    }
  }
}
