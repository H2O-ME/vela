import { useEffect, useState } from "react";
import { Info, X } from "lucide-react";
import type { SessionErrorInfo } from "@vela/shared";
import { cn } from "../lib/cn.js";
import { t } from "../i18n/messages.js";
import { Button } from "./ui/button.js";
import { DialogShell } from "./ui/prompt-dialog.js";

/**
 * 会话错误横幅（照 ZCode `ChatErrorBanner` 的壳）。
 *
 * 消费快照控制面的 `control.lastError`：轮失败后原因必须出现在输入框上方，
 * 不能只有时间线里一个失败图标（AGENTS「UI 状态覆盖自检」的 turn 失败出口）。
 *
 * 与 ZCode 的对齐点：
 * - 布局是中性圆角卡（bg-surface + 0.5px 边框 + backdrop-blur），不是警示色横条；
 * - 消息 truncate 单行；`detail` 存在时提供「展开详情」按钮，详情进独立
 *   Dialog（早期内嵌展开会把消息区撑高、滚动跳动，ZCode Bugfix 同结论）；
 * - 「复制」一键复制摘要 + code + 详情；
 * - **没有重试按钮**：ZCode 产品 UI 不渲染普通重试入口
 *   （`ConversationRowView.tsx`：协议兼容 retryTurn capability，但产品 UI
 *   不渲染），重试语义交给下一次发送。
 * - 关闭只隐藏本条（指纹见 `lib/sessionErrorKey`），不改投影。
 */
export function SessionErrorBanner({
  error,
  onDismiss,
}: {
  error: SessionErrorInfo;
  onDismiss?: () => void;
}) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  // 新错误到达时收起旧详情：对话框标题是旧消息，留着只会与横幅不一致。
  useEffect(() => {
    setDetailsOpen(false);
    setCopied(false);
  }, [error.code, error.at, error.message, error.detail]);

  async function handleCopy(): Promise<void> {
    // 照 ZCode buildErrorCopyText：摘要、code 与详情一起复制，转发时上下文完整。
    const text = [
      error.message,
      error.code,
      ...(error.detail ? ["", error.detail] : []),
    ].join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="w-full">
      <div
        role="alert"
        data-error-code={error.code}
        className={cn(
          "flex w-full flex-wrap items-center gap-2 rounded-xl border-[0.5px] border-[var(--color-border)]",
          "bg-card py-2 pr-2 pl-3 shadow-[var(--shadow-panel)]",
        )}
      >
        <div className="flex min-w-0 flex-1 basis-48 items-start gap-2 text-ui-base text-foreground">
          <Info aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-destructive" />
          <div title={error.message} className="line-clamp-2 min-w-0 font-medium [overflow-wrap:anywhere]">{error.message}</div>
        </div>

        {error.detail ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="shrink-0"
            onClick={() => setDetailsOpen(true)}
          >
            {t("chat.error.expandDetails")}
          </Button>
        ) : null}

        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="shrink-0"
          onClick={() => void handleCopy()}
        >
          {copied ? t("chat.error.copyFull.copied") : t("chat.error.copyFull")}
        </Button>

        {onDismiss ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="shrink-0"
            title={t("chat.error.dismiss")}
            aria-label={t("chat.error.dismiss")}
            onClick={onDismiss}
          >
            <X className="size-4" />
          </Button>
        ) : null}
      </div>

      {error.detail ? (
        <DialogShell
          open={detailsOpen}
          onCancel={() => setDetailsOpen(false)}
          labelledBy="vela-session-error-details-title"
          className="max-w-2xl"
        >
          <h2
            id="vela-session-error-details-title"
            className="text-ui-base leading-relaxed font-semibold break-words whitespace-pre-wrap text-[var(--color-foreground)]"
          >
            {error.message}
          </h2>
          <p className="mt-1 text-ui-sm text-[var(--color-foreground-subtle)]">
            {t("chat.error.expandDetails")}
          </p>
          <pre className="mt-3 max-h-[60vh] overflow-auto rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-ui-base whitespace-pre-wrap text-[var(--color-foreground-subtle)] select-text">
            {error.detail}
          </pre>
        </DialogShell>
      ) : null}
    </div>
  );
}
