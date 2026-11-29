import { isMainThread } from "node:worker_threads";

/**
 * 服务层统一 logger（照 ZCode `packages/services/src/logger/serviceLogger.ts`）。
 *
 * 约定（AGENTS.md「日志」节）：
 * - `debug` 只在开发环境落盘/输出（协议原始数据、流式 chunk、逐条工具更新）；
 * - `info`：进程 / 会话生命周期、权限结果、一次性初始化；
 * - `warn`：可恢复异常；`error`：崩溃、握手失败、鉴权丢失。
 *
 * 统一前缀 `[scope]` 让多服务并发输出仍可按 scope grep。
 */

const isDev =
  process.env.NODE_ENV === "development" || process.env.VELA_DEV === "1";

export interface ServiceLogger {
  debug(message: string, data?: unknown): void;
  info(message: string, data?: unknown): void;
  warn(message: string, data?: unknown): void;
  error(message: string, data?: unknown): void;
}

function formatData(data: unknown): string {
  if (data === undefined) return "";
  try {
    return " " + JSON.stringify(data);
  } catch {
    return " [unserializable]";
  }
}

export function createServiceLogger(scope: string): ServiceLogger {
  const prefix = isMainThread ? `[${scope}]` : `[${scope}:${process.pid}]`;
  return {
    debug(message, data) {
      if (!isDev) return;
      console.debug(`${prefix} ${message}${formatData(data)}`);
    },
    info(message, data) {
      console.info(`${prefix} ${message}${formatData(data)}`);
    },
    warn(message, data) {
      console.warn(`${prefix} ${message}${formatData(data)}`);
    },
    error(message, data) {
      console.error(`${prefix} ${message}${formatData(data)}`);
    },
  };
}
