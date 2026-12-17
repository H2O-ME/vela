/**
 * 插件源诊断码与错误类型（与 ZCode contracts 的 PluginDiagnosticCode 子集同值）。
 *
 * refreshFailure / UI 错误条只消费 code + message，code 词表保持上游同名，
 * 同一份诊断在两端长一个样。下载/解压/git 的实现细节在 http.ts / zip.ts /
 * git-source.ts，这里只放错误类型与映射。
 */

/** 与 ZCode contracts 对齐的诊断码子集（市场/源物化相关）。 */
export type PluginSourceDiagnosticCode =
  | "plugin_marketplace_invalid"
  | "plugin_marketplace_declaration_reserved"
  | "plugin_marketplace_source_unsupported"
  | "plugin_git_unavailable"
  | "plugin_archive_fetch_failed"
  | "plugin_dependency_cross_marketplace"
  | "plugin_dependency_cycle"
  | "plugin_dependency_missing";

export class PluginSourceMaterializationError extends Error {
  readonly diagnosticCode: PluginSourceDiagnosticCode;

  constructor(
    diagnosticCode: PluginSourceDiagnosticCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "PluginSourceMaterializationError";
    this.diagnosticCode = diagnosticCode;
  }
}

export class UnsupportedSourceError extends Error {
  constructor(kind: "marketplace" | "plugin", source: string) {
    super(
      `${kind === "marketplace" ? "Marketplace" : "Plugin"} source is recognized but not supported in this runtime: ${source}`,
    );
    this.name = "UnsupportedSourceError";
  }
}

/** Archive 不可用、必须回退系统 Git 的信号（子模块 / LFS / 非公开 HTTPS 仓）。 */
export class ArchiveRequiresGitError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(`GitHub Archive requires system Git fallback: ${reason}`);
    this.name = "ArchiveRequiresGitError";
    this.reason = reason;
  }
}

export class PluginZipDownloadError extends Error {
  readonly status?: number;
  readonly url: string;

  constructor(message: string, url: string, status?: number) {
    super(message);
    this.name = "PluginZipDownloadError";
    this.url = url;
    if (status !== undefined) this.status = status;
  }
}

export function getSourceDiagnosticCode(
  error: unknown,
): PluginSourceDiagnosticCode | undefined {
  return error instanceof PluginSourceMaterializationError
    ? error.diagnosticCode
    : undefined;
}

export function toSourceDiagnostic(error: unknown): {
  code: PluginSourceDiagnosticCode;
  message: string;
} {
  if (error instanceof UnsupportedSourceError) {
    return { code: "plugin_marketplace_source_unsupported", message: error.message };
  }
  const sourceCode = getSourceDiagnosticCode(error);
  const message = error instanceof Error ? error.message : String(error);
  if (sourceCode) return { code: sourceCode, message };
  if (message.includes("Cross-marketplace dependency")) {
    return { code: "plugin_dependency_cross_marketplace", message };
  }
  if (message.includes("dependency cycle")) {
    return { code: "plugin_dependency_cycle", message };
  }
  if (
    message.includes("Dependency not found") ||
    message.includes("Marketplace not found for dependency")
  ) {
    return { code: "plugin_dependency_missing", message };
  }
  return { code: "plugin_marketplace_invalid", message };
}

/** URL userinfo 剥离（诊断文本进状态文件/日志/截图前必过）。 */
export function redactPluginSource(source: string): string {
  const trimmed = source.trim();
  try {
    const url = new URL(trimmed);
    url.username = "";
    url.password = "";
    return url.toString();
  } catch {
    if (/^[^\s:@]+:[^\s@]+@/u.test(trimmed)) return "configured Git source";
    return trimmed;
  }
}

export async function cleanupBestEffort(
  cleanup: (() => Promise<void>) | undefined,
): Promise<void> {
  if (!cleanup) return;
  await cleanup().catch(() => undefined);
}

export function createCancelledError(): Error {
  const error = new Error("Plugin operation cancelled");
  error.name = "AbortError";
  return error;
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createCancelledError();
  }
}

export async function delayWithAbort(
  ms: number,
  signal?: AbortSignal,
): Promise<void> {
  throwIfAborted(signal);
  await new Promise<void>((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolvePromise();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      rejectPromise(createCancelledError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
