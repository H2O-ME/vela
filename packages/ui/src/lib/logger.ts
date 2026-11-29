type LogLevel = "debug" | "info" | "warn" | "error";

/**
 * 统一 UI logger（照 ZCode `packages/ui/src/logger.ts` 的分级语义）。
 *
 * - `debug` / `info` / `warn` 只在开发构建输出：生产 renderer 的 console
 *   格式化本身就有成本，流式高频日志不能进主线程。
 * - `error` 永远输出：崩溃路径的诊断信息不能被构建模式吞掉。
 * 偏离：ZCode 还会把 info/warn/error 经 `window.zcode.log` 桥接到主进程落盘，
 * Vela 的 preload 尚无日志桥，先只在 renderer 内输出。
 */
function isProductionBuild(): boolean {
  // 只看 Vite 的 PROD 标记：renderer 的构建模式由 Vite 注入，
  // ui 包不引 node 类型，也就读不到 process.env（ZCode 同款判断的宿主化裁剪）。
  return (
    (
      (import.meta as ImportMeta & { env?: { readonly PROD?: boolean } }).env ??
      {}
    ).PROD === true
  );
}

function log(level: LogLevel, args: readonly unknown[]): void {
  if (level !== "error" && isProductionBuild()) return;
  const fn =
    level === "debug"
      ? console.debug
      : level === "info"
        ? console.log
        : level === "warn"
          ? console.warn
          : console.error;
  fn(`[vela:ui]`, ...args);
}

export const logger = {
  debug: (...args: unknown[]) => log("debug", args),
  info: (...args: unknown[]) => log("info", args),
  warn: (...args: unknown[]) => log("warn", args),
  error: (...args: unknown[]) => log("error", args),
};
