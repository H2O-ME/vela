import { AlertCircle, RotateCw } from "lucide-react";
import { t } from "../i18n/messages.js";
import { Button } from "./ui/button.js";

/**
 * 会话订阅失败面板。
 *
 * 对齐 ZCode `SessionSubscriptionErrorPanel`：错误面板替换时间线与它的底部
 * 输入区，只给「重试」这一个动作。Vela 没有反馈入口，不伪造额外按钮。
 */
export function SessionLoadErrorPanel({
  message,
  onRetry,
}: {
  message: string;
  onRetry(): void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
      <AlertCircle className="size-5 text-[var(--color-danger)]" strokeWidth={2} />
      <div className="flex flex-col gap-1">
        <p className="text-ui-base font-medium text-[var(--color-foreground)]">
          {t("vela.session.loadFailed")}
        </p>
        <p className="max-w-md text-ui-sm leading-relaxed text-[var(--color-foreground-subtlest)]">
          {t("vela.session.loadFailedHint")}
        </p>
        <p className="mx-auto max-w-md break-words font-mono text-ui-xs text-[var(--color-danger)] select-text">
          {message}
        </p>
      </div>
      <Button variant="secondary" onClick={onRetry}>
        <RotateCw className="size-3.5" strokeWidth={2} />
        {t("vela.session.retry")}
      </Button>
    </div>
  );
}
