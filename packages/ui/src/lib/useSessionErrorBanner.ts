import { useCallback, useMemo, useState } from "react";
import type { SessionErrorInfo } from "@vela/shared";
import { createSessionErrorKey } from "./sessionErrorKey.js";

/**
 * 会话错误横幅的展示状态（ZCode `SessionPane.composerBanner` 的宿主化）。
 *
 * `control.lastError` 是投影事实，关闭只记指纹（最多 20 条）：
 * 同一条错误不会在下次 render 被"顶回来"，新错误（at/message/detail 变化）
 * 仍会展示。从 Workbench 拆出是因为宿主已接近 600 行上限，而这段状态
 * 与工作台布局无关。
 */
export function useSessionErrorBanner({
  sessionId,
  lastError,
  sessionLoading,
}: {
  sessionId: string | null;
  lastError: SessionErrorInfo | null | undefined;
  /** 连接中 control 还不可信（ZCode connecting 态没有快照，不展示错误）。 */
  sessionLoading: boolean;
}): {
  bannerError: { error: SessionErrorInfo; key: string } | null;
  dismissBannerError(): void;
} {
  const [dismissedKeys, setDismissedKeys] = useState<readonly string[]>([]);

  const bannerError = useMemo(() => {
    if (sessionLoading || !lastError) return null;
    const key = createSessionErrorKey(sessionId, lastError);
    if (dismissedKeys.includes(key)) return null;
    return { error: lastError, key };
  }, [dismissedKeys, lastError, sessionId, sessionLoading]);

  const dismissBannerError = useCallback(() => {
    if (!bannerError) return;
    const key = bannerError.key;
    setDismissedKeys((keys) =>
      keys.includes(key) ? keys : [...keys.slice(-19), key],
    );
  }, [bannerError]);

  return { bannerError, dismissBannerError };
}
