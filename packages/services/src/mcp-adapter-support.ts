import { pickChildProcessEnv, type McpServerConfig } from "@vela/shared";

/** Servers can echo configured credentials in SDK errors. These messages also reach logs and model history. */
export function safeMcpErrorMessage(error: unknown, config: McpServerConfig): string {
  let message = error instanceof Error ? error.message : String(error);
  const values = config.type === "stdio"
    ? Object.entries(config.env ?? {}).filter(([key]) => /key|token|secret|password|auth|credential/i.test(key)).map(([, value]) => value)
    : [...Object.values(config.headers ?? {}), ...(URL.parse(config.url)?.searchParams.values() ?? [])];
  const sensitive = new Set(values);
  for (const value of values) {
    const token = /^(?:Bearer|Basic)\s+(.+)$/i.exec(value)?.[1];
    if (token) sensitive.add(token);
  }
  for (const value of [...sensitive].filter(Boolean).sort((a, b) => b.length - a.length)) {
    message = message.replaceAll(value, "[redacted]");
  }
  return message;
}

/**
 * MCP 适配器的运行时支撑：超时、环境变量白名单、错误判定。
 *
 * 拆成独立文件而不是塞在适配器末尾，原因与 `mcp-descriptor.ts` 相同：
 * 这些函数没有连接状态，测试可以单独覆盖；与 record 状态机混在一起时，
 * 任何一个改动都难以判断"是否需要重连"。
 */

/**
 * 超时包装。
 *
 * 必须同时支持 AbortSignal：只靠 setTimeout 的话，用户点"停止"后
 * 连接任务仍会占着 record.connecting，下一次发送会复用一个已放弃的 Promise。
 */
export function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
  signal?: AbortSignal,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      const error = new Error(message);
      error.name = "McpTimeoutError";
      reject(error);
    }, timeoutMs);

    const cleanup = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      const error = new Error("MCP operation aborted");
      error.name = "AbortError";
      reject(error);
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
    if (signal?.aborted) onAbort();
  });
}

/** 配置比较：配置是权威来源，变了就必须重连，不能继续用旧进程。 */
export function sameConfig(left: McpServerConfig, right: McpServerConfig): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/**
 * 判定"连接已失效"。
 *
 * 只匹配 SDK 的固定措辞，不用宽泛的 error 名：宽匹配会把工具自己的
 * "connection reset" 业务错误也当成断连去重连，从而重复副作用。
 */
export function isNotConnectedError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message === "Not connected";
}

export function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && error.name === "McpTimeoutError";
}

/**
 * 判定"对端回了 JSON-RPC 错误"（照 ZCode `isPeerAnsweredError`）。
 *
 * 用途只有一个：ping 收到协议错误（例如 server 未实现 ping 方法）说明
 * **链路本身是活的**，不能据此把连接拆掉。ZCode 原文是
 * `error instanceof ProtocolError || typeof error.code === "number"`；
 * Vela 用的 SDK 版本没有导出 ProtocolError，因此只按"带数字 code 的错误"
 * 判断——JSON-RPC 错误对象必然带 `code`，而传输层错误（ECONNRESET 等）
 * 带的是字符串 `code`。
 */
export function isPeerAnsweredError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  return typeof code === "number";
}

/** stdio 子进程的环境变量白名单基准（与 bash 工具 / runProcess 共用同一份列表）。 */
export function filterEnv(source: NodeJS.ProcessEnv): Record<string, string> {
  return pickChildProcessEnv(source);
}
