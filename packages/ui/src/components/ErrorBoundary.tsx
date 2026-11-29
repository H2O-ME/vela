import { Component } from "react";
import type { ErrorInfo, ReactNode } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { cn } from "../lib/cn.js";
import { logger } from "../lib/logger.js";
import { t } from "../i18n/messages.js";
import { Button } from "./ui/button.js";

/**
 * React 错误边界（照 ZCode `packages/ui/src/ErrorBoundary.tsx`）。
 *
 * 根级边界（AppErrorBoundary）防止 renderer 入口的 render 抛错把整棵树
 * 卸载成白屏；ScopedErrorBoundary 让 sidebar / chat / header 等区域
 * 各自失败各自恢复，单个面板的崩溃不再扩大成整窗不可用。
 *
 * 偏离 ZCode：无 ARMS 上报与 `window.zcode.log` 日志桥（Vela 尚无对应
 * 基础设施），崩溃只进统一 logger；根级回退没有 DesktopWindowFrame 外壳。
 */

interface BoundaryState {
  error: Error | null;
  componentStack: string;
}

function normalizeError(error: unknown): Error {
  if (error instanceof Error) return error;
  return new Error(typeof error === "string" ? error : "Unknown error");
}

/** Error 跨序列化会丢 message/stack（boundary 日志里常见 "{}"），展开可诊断字段。 */
function serializeErrorForLog(error: Error): {
  name: string;
  message: string;
  stack?: string;
} {
  return {
    name: error.name,
    message: error.message,
    ...(error.stack ? { stack: error.stack } : {}),
  };
}

function haveResetKeysChanged(
  previousKeys: readonly unknown[] = [],
  nextKeys: readonly unknown[] = [],
): boolean {
  if (previousKeys.length !== nextKeys.length) return true;
  return previousKeys.some(
    (previousKey, index) => !Object.is(previousKey, nextKeys[index]),
  );
}

function errorSummary(error: Error): string {
  return error.message.trim() || t("appError.unknown");
}

/**
 * 根级边界：整树兜底，回退占满窗口并提供 重试 / 刷新。
 * `onReload` 由宿主注入（renderer reload 会触发主进程 reattach 同一个 Host）。
 */
export class AppErrorBoundary extends Component<
  {
    children: ReactNode;
    onReload?: () => void;
  },
  BoundaryState
> {
  override state: BoundaryState = { error: null, componentStack: "" };

  static getDerivedStateFromError(error: unknown): BoundaryState {
    return { error: normalizeError(error), componentStack: "" };
  }

  override componentDidCatch(error: unknown, errorInfo: ErrorInfo): void {
    const normalized = normalizeError(error);
    logger.error(
      "[AppErrorBoundary] React subtree crashed:",
      serializeErrorForLog(normalized),
      errorInfo.componentStack,
    );
    this.setState({ componentStack: errorInfo.componentStack ?? "" });
  }

  private handleReset = (): void => {
    this.setState({ error: null, componentStack: "" });
  };

  private handleReload = (): void => {
    if (this.props.onReload) {
      this.props.onReload();
      return;
    }
    if (typeof window !== "undefined") window.location.reload();
  };

  override render() {
    if (!this.state.error) return this.props.children;

    return (
      <div
        role="alert"
        className="flex h-full min-h-0 justify-center overflow-y-auto bg-[var(--color-background)] p-6"
      >
        <div className="w-full max-w-xl self-start rounded-2xl border border-[var(--color-danger)]/20 bg-[var(--color-surface)] p-6 shadow-sm">
          <div className="flex size-10 items-center justify-center rounded-2xl bg-[var(--color-danger)]/10 text-[var(--color-danger)]">
            <AlertTriangle className="size-5" />
          </div>
          <h1 className="mt-4 text-ui-lg font-semibold text-[var(--color-foreground)]">
            {t("appError.title")}
          </h1>
          <p className="mt-2 text-ui-base leading-relaxed text-[var(--color-foreground-subtle)]">
            {t("appError.description")}
          </p>
          <div className="mt-4 rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-2 font-mono text-ui-base text-[var(--color-foreground-subtle)]">
            {errorSummary(this.state.error)}
          </div>
          <div className="mt-5 flex flex-wrap gap-2">
            <Button type="button" size="sm" onClick={this.handleReset}>
              {t("appError.retry")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={this.handleReload}
            >
              <RefreshCw className="size-3.5" />
              {t("appError.reload")}
            </Button>
          </div>
          {this.state.componentStack ? (
            <details className="mt-4 rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-2">
              <summary className="cursor-pointer text-ui-base font-medium text-[var(--color-foreground-subtle)]">
                {t("appError.details")}
              </summary>
              <pre className="mt-2 max-h-[40vh] overflow-auto text-ui-base leading-5 whitespace-pre-wrap break-words text-[var(--color-foreground-subtle)]">
                {this.state.componentStack.trim()}
              </pre>
            </details>
          ) : null}
        </div>
      </div>
    );
  }
}

export type ScopedErrorBoundaryVariant =
  | "panel"
  | "inline"
  | "compact"
  | "silent";

/**
 * 局部边界：scope 命名分区，resetKeys 随 workspace/会话切换自动清错误
 * （否则用户离开出错区域再回来仍看到旧回退）。
 */
export class ScopedErrorBoundary extends Component<
  {
    children: ReactNode;
    scope: string;
    resetKeys?: readonly unknown[];
    variant?: ScopedErrorBoundaryVariant;
    className?: string;
  },
  BoundaryState
> {
  override state: BoundaryState = { error: null, componentStack: "" };

  static getDerivedStateFromError(error: unknown): BoundaryState {
    return { error: normalizeError(error), componentStack: "" };
  }

  override componentDidCatch(error: unknown, errorInfo: ErrorInfo): void {
    const normalized = normalizeError(error);
    logger.error(
      `[ScopedErrorBoundary:${this.props.scope}] React subtree crashed:`,
      serializeErrorForLog(normalized),
      errorInfo.componentStack,
    );
    this.setState({ componentStack: errorInfo.componentStack ?? "" });
  }

  override componentDidUpdate(previousProps: {
    scope: string;
    resetKeys?: readonly unknown[];
  }): void {
    if (
      this.state.error &&
      haveResetKeysChanged(previousProps.resetKeys, this.props.resetKeys)
    ) {
      this.setState({ error: null, componentStack: "" });
    }
  }

  private handleReset = (): void => {
    this.setState({ error: null, componentStack: "" });
  };

  private handleReload = (): void => {
    if (typeof window !== "undefined") window.location.reload();
  };

  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <ScopedErrorFallback
        error={this.state.error}
        componentStack={this.state.componentStack}
        onReset={this.handleReset}
        onReload={this.handleReload}
        variant={this.props.variant}
        className={this.props.className}
      />
    );
  }
}

function ScopedErrorFallback({
  error,
  componentStack,
  onReset,
  onReload,
  variant = "panel",
  className,
}: {
  error: Error;
  componentStack: string;
  onReset(): void;
  onReload(): void;
  variant?: ScopedErrorBoundaryVariant;
  className?: string;
}) {
  // silent：宿主愿意自行处理（例如整个面板被替换），边界只拦崩溃不画 UI。
  if (variant === "silent") return null;

  const summary = errorSummary(error);
  const showDetails = variant !== "compact";

  if (variant === "compact") {
    return (
      <div
        role="alert"
        className={cn(
          "flex min-h-10 items-center gap-2 border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2",
          className,
        )}
      >
        <AlertTriangle className="size-4 shrink-0 text-[var(--color-danger)]" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-ui-base font-medium text-[var(--color-foreground)]">
            {t("appError.sectionTitle")}
          </p>
          <p className="truncate font-mono text-ui-base text-[var(--color-foreground-subtle)]">
            {summary}
          </p>
        </div>
        <Button type="button" size="sm" variant="secondary" onClick={onReset}>
          {t("appError.sectionRetry")}
        </Button>
      </div>
    );
  }

  const content = (
    <>
      <div className="flex size-8 items-center justify-center rounded-lg bg-[var(--color-danger)]/10 text-[var(--color-danger)]">
        <AlertTriangle className="size-4" />
      </div>
      <h2 className="mt-3 text-ui-base font-medium text-[var(--color-foreground)]">
        {t("appError.sectionTitle")}
      </h2>
      <p className="mt-1 text-ui-base leading-5 text-[var(--color-foreground-subtle)]">
        {t("appError.sectionDescription")}
      </p>
      <div className="mt-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-2 font-mono text-ui-base text-[var(--color-foreground-subtle)]">
        {summary}
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button type="button" size="sm" onClick={onReset}>
          {t("appError.sectionRetry")}
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={onReload}>
          <RefreshCw className="size-3.5" />
          {t("appError.reload")}
        </Button>
      </div>
      {showDetails && componentStack ? (
        <details className="mt-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-2">
          <summary className="cursor-pointer text-ui-base font-medium text-[var(--color-foreground-subtle)]">
            {t("appError.details")}
          </summary>
          <pre className="mt-2 max-h-[32vh] overflow-auto text-ui-base leading-5 whitespace-pre-wrap break-words text-[var(--color-foreground-subtle)]">
            {componentStack.trim()}
          </pre>
        </details>
      ) : null}
    </>
  );

  if (variant === "inline") {
    return (
      <div
        role="alert"
        className={cn(
          "w-full rounded-xl border border-[var(--color-danger)]/20 bg-[var(--color-surface)] p-4",
          className,
        )}
      >
        {content}
      </div>
    );
  }

  return (
    <div
      role="alert"
      className={cn(
        "flex h-full min-h-0 items-center justify-center overflow-auto bg-[var(--color-background)] p-4",
        className,
      )}
    >
      <div className="w-full max-w-md rounded-xl border border-[var(--color-danger)]/20 bg-[var(--color-surface)] p-4 shadow-sm">
        {content}
      </div>
    </div>
  );
}
